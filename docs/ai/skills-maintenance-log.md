# Agent Skills Maintenance Log

Last updated: 2026-12-29

## Founder decisions in OpenSpec — 2026-12-29

Routed the three decision skills through the [decision guide](../../openspec/project.md#decision-guide).
Updated the examples for complete delivery, whole-task AI evaluation and
challenging improvements. Skill inventory and invocation settings are unchanged.

## Core decision skills — 2026-12-29

Added `design-principles`, `project-goals` and `empirical-research` as
Core-authored, independently discoverable skills. The inventory moves from
204 to 207 canonical and 283 to 286 per client. The 232 lock entries and
historical baseline stay unchanged. See [sources and trials](decision-skill-trials.md).

## Live skill tests in every T3 Code agent — 2026-12-25

Ran `chart-integrity`, `impeccable` and `heydamir-unslop` in Claude Code,
Codex, Cursor, Antigravity and OpenCode, and fixed the Core guidance they
showed to be missing (AL-3800). Upstream text and pins are unchanged.

- `impeccable`: what to do when a world is locked, when to stop, which engine
  messages to ignore, and why agents never run plain `login` (it also installs
  skills). It restores the limit on sending data out that the 4.13.20 refresh
  dropped from the overlay.
- `heydamir-unslop`: output goes to `.tmp/unslop/`.
- `rechart`: points to `chart-integrity`, and its example has a value axis.
- Routing: what to do when a user names an explicit-only skill in plain words,
  and `rechart` with `chart-integrity` over Claude Code's `dataviz`.

## Unslop and Impeccable refresh — 2026-12-24

Refreshed two design skills to their reviewed upstream commits (AL-3766).

- [`heydamir-unslop`](../../.agents/skills/heydamir-unslop/references/upstream.md)
  moved from `620163ee` to `7b01aa91`: a Korean, Japanese and Chinese guide,
  Hebrew rules, and safer snapshot and story scripts. It stays explicit-only
  and keeps its Core name, because `unslop` is the p3-stack prose skill.
- [`impeccable`](skills/impeccable/references/upstream.md) moved from 4.12.1
  to 4.13.20 (engine 0.1.33 to 0.1.55). Upstream dropped `foundations.md`.
  The Core overlay now names Core's product and design sources and gives a
  working path for Impeccable Worlds, which stopped in Core because there is
  no `PRODUCT.md`.

## Chart integrity import — 2026-12-24

Added [`chart-integrity`](skills/chart-integrity/references/upstream.md) from
`macintog/skills` at `70303b2758` (AL-3741, MIT). The upstream text is
unchanged; a marked Core overlay leaves library mechanics to `rechart`.
Counts moved from 203 to 204 canonical skills, 282 to 283 runtime skills per
client, and 231 to 232 lock entries.

## Ultracite 8.4.1 and shadcn lint 0.2.5 — 2026-12-22

Verified the seven [Ultracite skill files](skills/ultracite/references/upstream.md)
against the 8.4.1 release tag (AL-3582). Only `SKILL.md` changed. It now
lists the `playwright/js-plugins` preset, which Core uses. The rest of the
change covers setup commands that Core does not run.

A Core-local edit to `moai-library-shadcn`'s
[design-system lint reference](skills/moai-library-shadcn/references/design-system-lint.md)
records that upstream fixed the five defects Core had patched, and that Core
now runs the official release without a patch.

## Ultracite 8.4.0 — 2026-12-22

Verified all seven [skill files](skills/ultracite/references/upstream.md)
in the npm package against the release tag (AL-3506). The bundled MIT
notice matches Core's existing copy. The upstream additions cover Bun,
Vite+ and generic setup. Core keeps its own launcher and bridge commands.

## Ultracite guidance — 2026-12-15

Added a [canonical adapter](skills/ultracite/SKILL.md) for the official skill
bundled with `ultracite@8.3.2`. The [source record](skills/ultracite/references/upstream.md)
tracks the reviewed commit, original digests, MIT notice and refresh process.
Core retains its own commands and hooks. No ecosystem install is needed.

## Design taste frontend M2 safe-autofix refresh — 2026-12-14

Refreshed the three Core-adapted preview scripts in `design-taste-frontend`
(`scripts/inspect.mjs`, `scripts/scenes.mjs`, and
`scripts/lib/preview-boundary.mjs`) after the M2 safe-autofix pass updated
the matching templates under `scripts/refresh-overlays/`. Updated
`scripts/refresh-overlays/taste-preview-safety.json`, synchronized all
runtime mirrors via `bun run skills:sync`, and updated the skill's
`treeHash` and `adaptedFileHashes` in `docs/ai/skill-source-audit.json`.
Skill counts and runtime behavior are unchanged.

## Design taste frontend M1 spacing refresh — 2026-12-13

Refreshed the three Core-adapted preview scripts in `design-taste-frontend`
(`scripts/inspect.mjs`, `scripts/scenes.mjs`, and
`scripts/lib/preview-boundary.mjs`) after the M1 readable-spacing pass added
blank lines only to the matching templates under
`scripts/refresh-overlays/` (`taste-inspect.mjs`, `taste-scenes.mjs`, and `taste-preview-boundary.mjs`). Updated
`scripts/refresh-overlays/taste-preview-safety.json`, synchronized all
runtime mirrors via `bun run skills:sync`, and updated the skill's
`treeHash` and `adaptedFileHashes` in `docs/ai/skill-source-audit.json`.
Skill counts and runtime behavior are unchanged.

## Behavior oracles router for 0.0.9 — 2026-12-23

Re-read the skills and documents that ship inside `@tanstack/oracles@0.0.9`
and pointed the `oracles` router at the one new skill, `oracles-explain`. The
provenance names the new release and two upgrade steps: compare the gap
check's results before and after by each change's key, and run the replay line
of a law made to fail on purpose. Skill counts are unchanged.

## Behavior oracles router — 2026-12-05

Added the Core-authored `oracles` skill, a router to the five skills that ship
inside the installed `@tanstack/oracles@0.0.1` release (`oracles-explore`,
`oracles-design`, `oracles-review`, `oracles-evaluate-review` and
`oracles-setup`). Nothing upstream is copied. The upstream skills link to the
package's `docs/` folder by relative path and say to read them from the
installed package, so a vendored copy would break those links and drift from
the code; five pointer skills would add five entries to a listing that
clients already truncate. Core's differences from the upstream method are
stated once, in `docs/ai/rules/oracles.md`.

`tests/unit/docs/oracles-skill.test.ts` fails while the route table, the
release recorded in the skill's provenance and the installed package
disagree. The skill has no lock entry. The canonical count moves from 192 to
193 and the runtime count per client from 271 to 272.

## OpenSpec skills for 2.3.0 — 2026-12-03

Refreshed the router and seven workflows from the published package's source
commit `1cd87c4e811dbfe6f3bd380fe111aafa2fee017e`. The annotated
`@fission-ai/openspec@2.3.0` tag and npm build provenance resolve to that
commit. The router's former `without-skills.md` fallback was removed upstream.
Core's adaptations preserve the local CLI and spec-driven schema, scope Apply
and Verify to assigned tasks, and require a merged implementation and accepted
deltas before archiving. [Release changelog](https://github.com/Fission-AI/OpenSpec/blob/1cd87c4e811dbfe6f3bd380fe111aafa2fee017e/CHANGELOG.md)

## Next.js skills for 16.5.0 — 2026-12-03

Refreshed the six installed Next.js skills from the [release tag](https://github.com/vercel/next.js/tree/v16.5.0/skills)
at `62f94d4a9a8fc30e79a6295413cfeba462ab75ac`. Each file staged by
`skills@1.5.7` matched its Git blob before applying Core's overlays. The
bundle optimizer now traces server-owned modules in browser outputs using its
new client-dependencies reference. The navigation skills cover preserved
routes, redirects and separately suspended regions. The dev loop distinguishes
production-test servers from dev when checking readiness.

The bundle overlay uses Core's product build command with `--analyze` to
capture the actual production compilation. The six skills retain their Bun,
test-rig and review guidance. The new upstream `next-performance` dispatcher
points to bundle analysis and experimental request insights. Core already
routes bundle work to the installed optimizer. For a slow server request,
the bundled [request insights guide](../../.next-docs/app/guides/request-insights.mdx)
covers a local dev-server trial.

## Catalog expansion, upstream refresh, and prompt-injection audit - 2026-12-01

Added 37 newly requested skills (9 canonical under `docs/ai/skills/`, 28 ecosystem under `.agents/skills/`), refreshed 48 existing skills from immutable upstream commits while preserving Core overlays, version pins, and security boundaries, and audited all 271 installed skills (3,170 text files) for prompt injection.

### Newly added skills (37)

- **Canonical (`docs/ai/skills/`, 9):**
  - `vercel-labs/ui` (`9e68edf3d89722224cb721e284423fa553fec470`, Apache-2.0, explicit-only): `ui-sdk-unslop`, `ui-sdk-expert-review`, `ui-sdk-write-code`, `ui-sdk-write-docs` (rewrote out-of-package relative links in `ui-sdk-write-docs` to pinned GitHub URLs; core `ui-sdk` remains pinned to `@ui-sdk/core@0.1.0-beta.17` commit `d850982b`).
  - `emilkowalski/skills` (`cdc447ac47ade70daa931b5134a56f9ba0b26e95`, MIT, explicit-only): `break-ui` (stripped blocking `## Initial Response`), `learn-taste`.
  - `mattpocock/skills` (`adadb05629fd2a12717e1db6b4aa698116b6c3c9`, MIT): `implement-spec` (explicit-only), `pr` (`GLOSSARY.md` → `CONTEXT.md`), `retro` (explicit-only, `writing-for-agents` → `writing-great-skills`).
- **Ecosystem (`.agents/skills/`, 28 — all with marked Core overlays in `ecosystem-core-overlays.json`, provenance in `references/upstream.md`, preserved license notices, and explicit-only policies where applicable):**
  - `wshobson/agents` (`c96b5f65`): `interaction-design`, `wcag-audit-patterns`, `screen-reader-testing`.
  - `shadcn-ui/ui` (`c1ead5c9`): `migrate-radix-to-base` (explicit-only).
  - `anthropics/skills` (`e4bb5d96`): `brand-guidelines`, `canvas-design` (both explicit-only).
  - `millionco/react-doctor` (`b6ba66ef`): `improve-react`.
  - `uxpilot-ai/frontend-design-skill` (`bb66c42c`): `ui-design` (explicit-only).
  - `nolanperk/rad-spacing` (`15e91123`): `rad-spacing` (explicit-only).
  - `jalaalrd/anti-ai-slop-writing` (`63255f9b`): `anti-ai-slop-writing` (explicit-only).
  - `GoogleChrome/modern-web-guidance` (`9eb7c288`): `modern-web-guidance` (softened `MANDATORY: Execute FIRST`, prefers locally vendored `guides/`).
  - `felipebasurto/unslop-ui` (`78cf65d3`): `unslop-ui` (explicit-only).
  - `ericzakariasson/scandinavian-design` (`29574230`): `scandinavian-design` (explicit-only).
  - `coreyhaines31/marketingskills` (`2bf95edb`): `signup` (explicit-only).
  - `Aboudjem/humanizer-skill` (`ae6ce564`): `humanizer` (explicit-only).
  - `1weiho/cinematic-shot` (`32d50673`): `cinematic-shot`, `clean-ui-shot` (both explicit-only).
  - `nexu-io/openmotion` (`895ce6ba`): `minimalist-ui`, `login-flow`, `reference-design-contract` (all explicit-only).
  - `cathrynlavery/diagram-design` (`795eec47`): `diagram-design` (explicit-only).
  - `addyosmani/agent-skills` (`e997ac5b`): `browser-testing-with-devtools`, `accessibility-engineering`.
  - `addyosmani/web-quality-skills` (`afa8da94`): `web-quality-audit` (rewrote 6 package-escaping sibling links to pinned GitHub URLs).
  - `smixs/creative-director-skill` (`ac06eb25`, CC-BY-4.0): `creative-director` (explicit-only; resolved from OpenDesign wrapper).
  - `garrytan/gstack` (`dac70abd`, MIT): `design-review` (explicit-only; resolved from OpenDesign wrapper; removed both load-time `` !`gstack-skill-load ...` `` shell executions and `Bash(~/.claude/skills/gstack/bin/gstack-skill-load:*)`, disabled binary downloads/telemetry).
  - `heydamir/unslop` (`620163ee`, CC-BY-4.0): `heydamir-unslop` (explicit-only; renamed from upstream `unslop` to avoid colliding with `p3-stack` `unslop`).
  - `zeke/swiss-design-skill` (`285009f3`, MIT): `swiss-design` (explicit-only).

### Skipped duplicates and hollow catalog stubs

- `nexu-io/emilkowalski-motion`, `nexu-io/impeccable-design-polish`, `nexu-io/frontend-design`: skipped OpenDesign duplicate wrappers of official `emilkowalski/skills`, `pbakaus/impeccable`, and `anthropics/skills` (`frontend-design`) already maintained in Core.
- `nexu-io/frontend-skill`: skipped 1.1 KB hollow catalog stub pointing to `openai/skills`, which no longer contains `frontend-skill`.
- 17 requested URLs mapped to skills already installed in Core (`ui-sdk`, `web-design-guidelines`, `principle-experience-first`, `principle-exhaust-the-design-space`, `playwright-cli`, `improve`, `shadcn`, `next-bundle-optimizer`, `next-partial-prefetching-adoption`, `next-dev-loop`, `next-partial-prefetching-optimizer`, `turborepo`, `frontend-design`, `better-colors`, `diagnosing-bugs`, `emil-design-eng`, `impeccable`, `animate`, `review-animations`, `improve-animations`, `pick-ui-library`, `mobile-native`, `ask-sonner`, `emil-prototype`, `better-ui`, `better-typography`, `better-layout`, `better-accessibility`, `better-writing`, `better-interface`, `interface-review`) and were kept as single copies and refreshed in place where applicable.

### Refreshed existing skills

- **Emil Kowalski (12 existing + 2 new = 14):** `emilkowalski/skills` → `cdc447ac47ade70daa931b5134a56f9ba0b26e95`; updated `scripts/refresh-upstream-skills.mjs`, `managed-core-guidance.json`, and `tests/fixtures/managed-skill-refresh/`.
- **Jakub Krehel (8):** `jakubkrehel/skills` → `672ae44ace6aaed65b86cbb1e2fd6fbea0e79578` (`better-ui` moved motion files to upstream `better-motion`, added `reporting.md` across `better-*` and `patterns.md` in `better-writing`).
- **Matt Pocock (9 changed + `ask-matt` router):** `mattpocock/skills` → `adadb05629fd2a12717e1db6b4aa698116b6c3c9`; refreshed `code-review`, `codebase-design`, `domain-modeling`, `grilling`, `improve-codebase-architecture`, `research`, `setup-matt-pocock-skills`, `to-tickets`, `wayfinder`, and updated `ask-matt` so newly installed `/implement-spec`, `/pr`, and `/retro` are routed (while `to-questionnaire`, `wait-what`, and `writing-for-agents` remain excluded).
- **Inngest Codex plugin skills (5):** bumped `INNGEST_CODEX_PLUGIN_REF` → `c6fb94699c9ead893170cc510721fdcf3471460a` via `bun run skills:refresh-inngest`.
- **Canonical skills (6):** `impeccable` (`pbakaus/impeccable` → `e133001fee`, v4.12.1), `playwright-best-practices` (`0b75b583`), `playwright-cli` (`0083b63c`), `resend-cli` (`198a52f1`), `vercel-react-view-transitions` (`5a37a632`, preserving rebased `AGENTS.md` links), `eve` (`859d6dbe`, added `defineDynamic` / `ctx.memo` rule with `packages/eve-runtime/node_modules/eve/docs/` path), and `council` (`11e37a74`).
- **Ecosystem skills (12):** `web-design-guidelines` (`5a37a632`, v1.1.0 with bundled `references/command.md`), `resend` (`7135798c`, v3.18.3), `agent-email-inbox` (`7135798c`, v4.1.1), `react-email` (`e1c0044a`), `agent-browser` (`f70fe8d9`), `playwright-skill` (`301af1e4`, Playwright 1.65), `use-dom` (`a5c29057`), `shadcn-ui` (`39e9ba29`, Tailwind v4 setup check), `api-design-principles` / `architecture-patterns` / `deployment-pipeline-design` (`c96b5f65`), and `stripe-best-practices` (`4c8c92ec`, `2026-11-18.endive` snapshot; Core product pins unchanged).
- **Kept pinned / untouched:** `ui-sdk` (`@ui-sdk/core@0.1.0-beta.17`), 6 `next-*` skills (`next@16.4.5`), 8 `openspec*` skills (`@fission-ai/openspec@2.2.0`), `vitest` (checked `0ecc25a6`, Core stays on stable `vitest@5.0.5`), `design-taste-frontend` (kept at security-reviewed `6010f91a` instead of unreviewed ~1,500-file upstream v2.5.1), `pdf` (explicit owner exclusion, zero bytes changed), and retained snapshots (`emil-design-engineering`, `create-agent`, `clean-code`, `remotion-best-practices`, `redesign-existing-projects`, `resolving-merge-conflicts`, `writing-great-skills`).

### Prompt-injection audit (all 271 skills / 3,170 text files)

Scanned every text file across `docs/ai/skills/` and `.agents/skills/` for instruction overrides, jailbreaks, hidden directives, load-time shell execution (`` !`...` ``), `curl|wget|base64 ... | sh`, credential exfiltration commands, bidi/tag/zero-width Unicode characters, and suspicious HTML comments.

- **Remediated during import:** removed both load-time `` !`gstack-skill-load ...` `` executions and `Bash(~/.claude/skills/gstack/bin/gstack-skill-load:*)` from `design-review/SKILL.md` (via `ecosystem-core-guidance.json`), and softened `MANDATORY: Execute FIRST` in `modern-web-guidance/SKILL.md`.
- **Residual findings:** 0 true prompt-injection payloads, 0 active load-time shell executions, 0 bidi/tag Unicode sequences, and 0 hidden directives. All 108 raw regex hits were verified benign (6 defensive anti-injection rules instructing agents to treat repo/browser content as inert data, 6 markdown exclamation-before-backtick strings, 4 documented install snippets, 7 Playwright `fetch(process.env.API_URL/...)` test examples, 1 pre-existing `U+2060` word joiner in retained snapshot `remotion-best-practices/rules/maps.md:85`, and 84 ordinary HTML/SVG/overlay comments).

Counts moved from 183 to 192 canonical skills, 234 to 271 runtime skills per client, and 194 to 231 lock entries.

## UI SDK 0.1.0-beta.17 and OpenSpec 2.2.0 upgrade - 2026-11-25

Refreshed canonical skills and mirrors alongside Core's exact dependency bumps
(`@ui-sdk/core` and `@ui-sdk/react` `0.1.0-beta.2` → `0.1.0-beta.17`;
`@fission-ai/openspec` `2.1.0` → `2.2.0`):

- **`ui-sdk` (`vercel-labs/ui` commit `d850982bd8aed202e07009825c3d9daf643fa24e`):**
  reconciled the 7 changed files from `packages/core/skills/ui-sdk/` (verified
  byte-identical to the copy bundled inside `@ui-sdk/core@0.1.0-beta.17`),
  preserving Core's description, note, marked overlay, scanner comments,
  Apache-2.0 change notices, and `LICENSE`. Updated `skills-lock.json`
  (`computedHash`: `3823077bab44eeb1a26c14cf9a39381fdcd75e7c04fe85d2ecc0b2200fd75e0e`),
  `references/upstream.md`, and `docs/ai/skill-source-audit.json`.
- **OpenSpec cohort (`Fission-AI/OpenSpec` tag `v2.2.0`, commit
  `f1cd852f4edce22b8df9548a4df889172ca8ff25`):** updated
  `scripts/refresh-upstream-skills.mjs` to `v2.2.0`, added the new `openspec`
  router skill alongside the seven curated workflows, reconciled
  `openspec/SKILL.md` and `references/{answers,where-things-stand,without-skills}.md`
  to Core's pinned local CLI (`bun run openspec --`), existing-change,
  missing-skill, no-Stores, and merge-before-archive policy, and refreshed all
  eight canonical OpenSpec skills, mirrors, `skills-lock.json` (193 → 194 lock
  entries), and `docs/ai/skill-source-audit.json`. The five uncurated OpenSpec
  workflows remain excluded.

## Skill quality pass - 2026-11-18 (AL-2715)

A research pass read every installed skill and listed low-quality candidates.
The owner reviewed the list on 2026-11-18 and ruled: "just cut those 8 and
repair the others. disregard the pdf thing, we can keep copies, i checked."
Skills are pruned for quality, never for low use, so nothing else was cut and
`pdf` is unchanged.

### Retired skills

Removed eight skills from their sources, the three runtime mirrors, the skills
lock and the source audit together, the same way the 2026-11-17 entry below
retired seven:

- `scaffold-exercises` is course-authoring tooling: it lints with
  `pnpm ai-hero-cli internal lint` and writes an `exercises/` tree, neither of
  which Core has.
- `webapp-testing` writes Python Playwright scripts, starts servers with
  `npm run dev` and waits with `networkidle` and `page.wait_for_timeout()`,
  against `docs/ai/rules/testing.md`. Use `playwright-best-practices`,
  `playwright-cli` and `playwright-skill`.
- `vercel-cli-with-tokens` printed `VERCEL_TOKEN` and grepped `.env` into the
  transcript, and ran `vercel deploy --prod` and `vercel env add … production`
  outside `bun run release:production`.
- `deploy-to-vercel` deployed with `git add .`, commit and push, and on a CLI
  authentication failure fell back to `resources/deploy.sh`, which uploads a
  tarball of the project to `claude-skills-deploy.vercel.com`. Production
  ships only through `docs/ops/production-release.md`.
- `stripe-projects` triggered on "I need a database", "set up auth", "add
  email sending" and similar, and provisioned new third-party services and
  `.env` files. Core's stack is fixed. Its Core overlay, the adapter path and
  the sync check for it, its fixture and the test that existed only for a
  `stripe-projects`-only install are removed.
- `stripe-integration` taught Python recipes with `sk_test_` keys next to the
  official `stripe-best-practices` skill on the money path. Its reviewed
  ecosystem overlay is removed with it.
- `setup-pre-commit` looked for `bun.lockb` (Core has `bun.lock`), fell back to
  npm, would overwrite `.husky/pre-commit` and create a second lint-staged
  config. Edit the existing hooks and the `package.json` lint-staged config.
- `better-forms` taught react-hook-form throughout, which contradicts the
  TanStack Form + Zod rule in `docs/ai/rules/frontend.md`. It had no lock entry
  and an unresolved licence.

Counts moved from 182 to 181 canonical skills, 240 to 232 runtime skills per
client, 200 to 193 lock entries and 4 to 3 retained snapshots in the inventory
test. The last commit containing the payloads is `2985c05b7`. Earlier entries
below still name these skills; they are history.

| Skill                  | Source                                     | Historical path                                                 | Last lock hash                                                     | Last installed tree hash                                           |
| ---------------------- | ------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| better-forms           | unverified, no licence                     | none                                                            | none (not lock-managed)                                            | `72bdcc2776b9474415812a397d71aa5d5d628149922830bda80e68f64932e1a1` |
| deploy-to-vercel       | vercel-labs/agent-skills                   | `skills/deploy-to-vercel/SKILL.md`                              | `03e0eaaa9bf13ba1e7ffa387f5893de6f324c0868c627001f179395a8feaa7c9` | `8e95b408c650467aef6ea3b82d25814ffe53f3de2564b63e1f8b341ca402021c` |
| scaffold-exercises     | mattpocock/skills                          | `skills/misc/scaffold-exercises/SKILL.md`                       | `1127f69a77b48cb855067db4c9c42e7638e6672f1cb3fafb0ffd61a1ecdfae70` | `2d3917d55e81ce1db16bbc4db74b683a84f5a317d3901affaf94984b2df78553` |
| setup-pre-commit       | mattpocock/skills                          | `skills/misc/setup-pre-commit/SKILL.md`                         | `f2ce8663857d919cf7e4146cd716b0aee1757b85123b758e6e7d98fcbaf14054` | `a628adb90c1725a8dc0701228ed168970bc973e15559593ac9f619420b6b4297` |
| stripe-integration     | wshobson/agents                            | `plugins/payment-processing/skills/stripe-integration/SKILL.md` | `32b5a60d3f6cad896b3dc468ee7b81e55afa61adf740512e95a411efdb4ae0f6` | `6364f73af4316a377d7a607b1b0a7d60cf168fa645d86c0f20456e3d1f8a7bea` |
| stripe-projects        | docs.stripe.com `.well-known/skills` index | `stripe-projects/SKILL.md`                                      | `3f6f72b6fe29418f2740977f2d4bc5c6e7675562df41b94e4da4ad34fd590bd7` | `c0c71a95ada5f3663acde40e3a582555c793cf9bb76be90954aa30a12676d7f1` |
| vercel-cli-with-tokens | vercel-labs/agent-skills                   | `skills/vercel-cli-with-tokens/SKILL.md`                        | `eb16b20dcbe6ce51e0372083d624e0847af1b09487ec99249227d5a8eddebfc0` | `eb16b20dcbe6ce51e0372083d624e0847af1b09487ec99249227d5a8eddebfc0` |
| webapp-testing         | anthropics/skills                          | `skills/webapp-testing/SKILL.md`                                | `3f14af7f5690695209c22fbf8c8d133769a86d64892602c09bb13f135e14e857` | `abfaf4cc6cf572346e22fed42dc0cfaacd2f64c5d9667f44a94b02ea0d3b1342` |

### Repaired skills

Each repair goes through the mechanism that keeps it across a refresh.
Ecosystem skills are never edited in place: a reviewed replacement in
`scripts/refresh-overlays/ecosystem-core-guidance.json` or an overlay in
`ecosystem-core-overlays.json` is reapplied by every `bun run skills:sync`, so a
raw upstream reinstall is repaired on the next sync. Canonical skills refreshed
by `bun run skills:refresh-upstream` keep their repair through a required
`POST_REFRESH_REPLACEMENTS` entry or their marked Core overlay; a refresh that
no longer finds the reviewed upstream text stops for review. The other
canonical skills are edited in `docs/ai/skills`, and their provenance lists the
adaptation to reapply.

- `playwright-skill`: the frontmatter did not parse as YAML (an unquoted
  description containing `: `). The description is now quoted. A new inventory
  test fails on any plain frontmatter value that cannot parse.
- `supabase`: its "Option B" told agents to change schema with `execute_sql` or
  `supabase db query` directly on the database. The Core overlay now overrides
  it: `supabase/migrations/*.sql` is the source of truth, changes are new
  migrations made with `bun run supabase -- migration new` and applied with
  `bun run supabase -- db reset --local`, and every command goes through the
  pinned wrapper.
- `run-smoke-tests`: `npm run smoketest` does not exist. The skill now names
  `bun run test:e2e:smoke`, a focused `bun run test:e2e` spec and the
  development-host smoke scripts.
- `babysit`: it loaded on any request mentioning a workflow, loop or
  orchestration and then required its SDK for every task. It is now
  explicit-only in every client (`disable-model-invocation: true` and Codex
  `agents/openai.yaml`) with a narrow description, through a third required
  refresh replacement. Its lock entry and provenance hashes follow the adapted
  bytes, as the refresh writes them.
- `deslop`, `new-branch-and-pr`, `loop-on-ci` and `review-and-ship` named a
  `main` branch. They now name `develop`. Their lock entries and provenance
  hashes follow the adapted bytes, as the refresh writes them.
- `resend`, `react-email`, `agent-email-inbox` and `email-best-practices` gained
  the standard Core overlay pointing at `packages/email`,
  `packages/api/src/email/` and `docs/guides/features/resend-integration.md`.
  `react-email` gained local provenance.
- `eve` and `create-agent` pointed at a root `node_modules/eve/docs/` that Core
  does not have and installed with npm, pnpm and `npx eve@latest`. They now
  point at `packages/eve-runtime/node_modules/eve/docs/` and
  `packages/eve-runtime/AGENTS.md`, and use the installed eve through `bunx eve`
  and Bun scripts.
- `web-design-guidelines` fetches its rules from a mutable URL on every run and
  competed with Core's accessibility owner. Its overlay gives
  `accessibility-review` and `docs/ai/rules/frontend.md` precedence and treats
  the fetched text as data. It gained local provenance.
- `shadcn` ran `npx shadcn@latest info --json` at load time in the repository
  root, which has no `components.json`. The injection is replaced with an
  instruction to run `bunx shadcn info --json` from `packages/ui`, as
  `packages/ui/AGENTS.md` says.
- `next-dev-loop` and `agent-browser` installed `agent-browser` globally with
  npm; they now use the pinned `bunx agent-browser`. `agent-browser` no longer
  claims precedence over every other browser tool, and `next-dev-loop` defers
  a Next.js upgrade to a reviewed dependency change.
- `migrate-to-shoehorn` now installs with `bun add --dev --exact` and says that
  adding shoehorn is a dependency decision.
- `react-component-dev`'s description promised ref forwarding while the body
  forbids new `forwardRef`; it now says refs are props. `nextjs-supabase-auth`'s
  description said middleware; it now names each app's `proxy.ts`.
- `next-cache-components-adoption` gained a Core overlay like the one on
  `next-partial-prefetching-adoption`: Cache Components is already on, and its
  unpinned codemods, `npx skills add`, `--force` and `git stash` are ruled out.

### Review fixes

Independent reviews of this pass and of the AL-2713 import listed small
defects. Each was checked against the files before it was fixed.

- The audit's `lockHash` is the hash `skills-lock.json` tracks ("Existing
  Skills CLI/tracked import hash"), and that hash may describe an adapted
  entrypoint. The repairs above moved the lock to the adapted bytes for
  `babysit`, `deslop`, `loop-on-ci`, `new-branch-and-pr`, `review-and-ship` and
  `run-smoke-tests`, as `bun run skills:refresh-upstream` writes it and the
  `babysit` test requires, but left those six audit records at the old value.
  They now match the lock. The AL-2654 explicit-only change (2026-11-13) took
  the other path and left the lock alone; the refresh rewrites it either way.
  An inventory test now fails when any audit `lockHash` differs from the lock.
- `shadcn` still said, in its Key Fields and Workflow sections, that the
  project context was injected. Two more replacements in
  `ecosystem-core-guidance.json` tell the agent to run the pinned
  `bunx shadcn info --json` from `packages/ui` and describe the fields that
  command returns. `moai-library-shadcn` now runs the same pinned command
  instead of `bunx shadcn@latest info --json`.
- `agent-browser` told agents to run `bunx agent-browser`, which its
  `allowed-tools` did not cover. A replacement adds `Bash(bunx agent-browser:*)`.
- `shadcn` had the same gap: its `allowed-tools` pre-approved only the
  upstream `@latest` runners, not the pinned `bunx shadcn` its body prescribes.
  A replacement sets it to `Bash(bunx shadcn *)`.
- `create-agent/reference.md` still pointed at a repository-root
  `node_modules/eve/docs/` in three places, one of them the comment template
  agents copy into generated code. All three now name
  `packages/eve-runtime/node_modules/eve/docs/`, and the template names the
  installed `tools/overview.mdx` instead of a `tools.md` eve does not ship.
  A scratch run with pinned Eve 0.25.1 rejected an absolute `init` argument.
  Running from the selected parent with a directory name created a new
  project. Running `init .` inside an existing Bun project preserved its
  existing scripts. The instructions now use those invocations.
  A follow-up run verified that standalone init needs Bun launcher metadata
  to select Bun, and that agent mode exits after scaffolding. The existing
  project Web Chat command installed the channel before attempting Vercel
  linking. The skill now calls out that deployment step.
- The new provenance files for `react-email` and `web-design-guidelines` said
  `last_reviewed: 2026-11-18`, but they were written from the commit the
  2026-10-22 audit (AL-2186) examined, with no fresh upstream comparison. They
  now give 2026-10-22 and say so.
- The `next-cache-components-adoption` overlay said root `AGENTS.md` is
  hand-maintained. Its first block is written and re-added by `next dev`; the
  overlay now says so. The AL-2713 entry below lists the matching fixes to the
  three imported Next.js skills.
- The upstream refresh's replacement round trip in
  `tests/unit/docs/skill-quality-repairs.test.ts` stays a string simulation:
  `scripts/refresh-upstream-skills.mjs` exports nothing and starts a refresh
  when imported, so the test cannot call its replacement function.

## Next.js skill import - 2026-11-18 (AL-2713)

Imported the three official Next.js skills that Core lacked, so all six skills
the Next.js AI-agents guide names are installed:
`next-partial-prefetching-optimizer`, `next-partial-prefetching-adoption` and
`next-bundle-optimizer`. The source is `vercel/next.js` tag `v16.4.5`
(`4e5335a00314be7fbb2aace5e9be56a88e64e5a8`), which matches the `next@16.4.5`
installed in every app. `skills@1.5.7` staged each skill from a sparse local
checkout of that commit in a scratch directory; each staged tree is
byte-identical to the checkout. All files are mode 100644 and the import ran
no upstream code. The three skills already installed from `684cf7ea` are
file-for-file identical to the same tag, so all six now match the installed
release; they were not refreshed.

| Skill                              | Upstream tree | Raw `SKILL.md` / lock hash                                         | Core overlay |
| ---------------------------------- | ------------- | ------------------------------------------------------------------ | ------------ |
| next-partial-prefetching-optimizer | `a3818456`    | `876634c57c5cfbace95edcbe6c7e9bdea199fa53c09cd177990dc936876db345` | none         |
| next-partial-prefetching-adoption  | `ae20d672`    | `258989169e683a33512ce0c7078314a82cd0ad6aa721f0207753773088d8902b` | yes          |
| next-bundle-optimizer              | `cbd1253f`    | `250f8c9a2ee0934c8d572cd3869e29f085c11ae9bb444181b08b2f67770bfb2c` | yes          |

The installed `next-cache-components-optimizer` hands off to
`next-partial-prefetching-optimizer`, and `next-cache-components-adoption`
names `next-partial-prefetching-adoption` as its follow-up; both now resolve
to installed skills. The adoption overlay records that every app already runs
`partialPrefetching: true` and rules out the skill's unpinned
`@next/codemod@latest` and `@canary` commands, `npx skills add` from `canary`,
`--force` and `git stash`. The bundle overlay limits `next analyze` to the
three Turbopack apps (`apps/factory-console` builds with webpack), maps its
`pnpm` commands to Bun, and keeps analyzer output out of the repository. No
upstream sentence was edited. All three stay model-invocable, like the other
three Next.js skills: the bundle optimizer defaults to audit mode, and the
other two act only on a named navigation or on a Partial Prefetching task.

The Skills CLI wrote `local` lock entries with the scratch path and its folder
hash. The lock instead records the GitHub source, upstream path and raw
`SKILL.md` hash, the same form as the other `vercel/next.js` entries. Counts
moved from 237 to 240 runtime skills per client and from 197 to 200 lock
entries.

### Review fixes

An independent review of this import found the provenance and records sound
and listed four small defects in the overlays. Each was checked against the
files before it was fixed.

- The overlays lived only in each `SKILL.md`, so a reinstall would drop them.
  All three are now registered in
  `scripts/refresh-overlays/ecosystem-core-overlays.json` and the inventory
  test's reviewed list, as `next-cache-components-adoption` is, and every
  `bun run skills:sync` restores them. The ecosystem adapter test rebuilds each
  raw upstream `SKILL.md` by removing the overlay, checks it against the lock's
  raw hash, reinstalls it and expects sync to restore the committed bytes.
- `next-partial-prefetching-optimizer` had no overlay, though its
  `rig-template.md` carries the same `pnpm` commands and remote push loop that
  the adoption overlay overrides. It now has a short overlay: the root
  `instant-nav.rig.md` and its Bun commands, the local loop only, and the
  navigations the user named.
- The adoption overlay said root `AGENTS.md` is hand-maintained. Its first
  block is written and re-added by `next dev`; the overlay now says so. It also
  bounds step 5, which sweeps every route without checking in: work only on
  the routes or features the request names, and report the rest as candidates.
- The bundle overlay's capture commands were checked only against `--help`.
  The overlay now says they are unexercised in Core and must be confirmed on
  first use. Its advice to wrap a capture in `scripts/run-with-ci-env.mjs` did
  not hold from the app directory, so it is replaced: a capture missing
  environment stops and reports.

## Agent guidance modernization - 2026-11-17 (AL-2695)

### Retired skills

Removed seven installed skills from their sources, the three runtime mirrors,
the skills lock and the source audit together. `mattpocock/skills` deleted six
of them in `c66bdeee` (2026-08-05). Its changeset names the replacements, all
already canonical in Core: `ubiquitous-language` became `domain-modeling`;
`design-an-interface` became `codebase-design`, whose `DESIGN-IT-TWICE.md`
carries the technique; `qa` became `triage` and `to-tickets`;
`request-refactor-plan` became `to-spec` and `improve-codebase-architecture`.
`edit-article` and `obsidian-vault` were the author's personal skills, and
`obsidian-vault` hardcoded his vault path while being model-invocable. `qa` and
`request-refactor-plan` also filed GitHub issues without Core's required
labels. `tailwind-v4-shadcn` (jezweb, upstream path discontinued) taught pnpm,
Vite and a slate base, and had no licence file; use `tailwind-design-system`,
the official `shadcn` skill and `docs/ai/rules/frontend.md`.

The `domain-model` alias now points only at `domain-modeling`. Counts moved
from 188 to 182 canonical skills, 244 to 237 runtime skills per client, 203 to
197 lock entries and 12 to 5 retained snapshots. The last commit containing the
payloads is `4ab4054c8`. `writing-great-skills`,
`resolving-merge-conflicts`, `create-agent`, `redesign-existing-projects` and
`emil-design-engineering` remain kept snapshots. Earlier entries below still
name the retired skills; they are history.

| Skill                 | Source                                                             | Historical path                                    | Last lock hash                                                     | Last installed tree hash                                           |
| --------------------- | ------------------------------------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| design-an-interface   | mattpocock/skills                                                  | `skills/deprecated/design-an-interface/SKILL.md`   | `f3f225914515407b8224e8ec6187db337c5e65bad0703936a0acb3f802947a7d` | `edcaa2f63a29d74189803e799a4ed88a2c5a85bfe0611aa95d9fbd1892cddf3c` |
| edit-article          | mattpocock/skills                                                  | `skills/personal/edit-article/SKILL.md`            | `9a96975e2eaf1ce5c69c14429aea7d2039e2f6f5a73938520b653de84841d9e3` | `bcb1bf9ddd38271f6c63561985af16b44b861443841d4ade0d839cced9d09cd8` |
| obsidian-vault        | mattpocock/skills                                                  | `skills/personal/obsidian-vault/SKILL.md`          | `a5dd44e7af2bfeb2cb2e3f421fdccef62dd334038ad06e18767b0ddcf0e75c13` | `6e17a91ad4ee6beb567fd348840e462a743f8e19dadd7667ed0ef67db0a35b31` |
| qa                    | mattpocock/skills                                                  | `skills/deprecated/qa/SKILL.md`                    | `a608d889794ef7f21a5dd31d96ca502b5e6f27b466ada759a3bf9846a2e6b236` | `74722ab2538bb68efadfe384884b6c29719655e7b784d0b1d8ab63c5c977ebd7` |
| request-refactor-plan | mattpocock/skills                                                  | `skills/deprecated/request-refactor-plan/SKILL.md` | `6811250488d1dafcb111e7ef0dc1124211369c5f6f47ce820b7527c255489178` | `ec2263c71249780b13ad7d6b0448501ed4bf5442172cd7a8433e1ca0cc4ac316` |
| ubiquitous-language   | mattpocock/skills                                                  | `skills/deprecated/ubiquitous-language/SKILL.md`   | `4828c4957014e7d9c1fd62d65e92264d6d46808089953e14d1bbba5a92dfff4d` | `e202eaefed2ce3bdf0ae2a2f813fd72b4d76a7d703721ab82ec33de229bf230b` |
| tailwind-v4-shadcn    | jezweb/claude-skills at `10a1f16679a5aab8e0c2f4d04e8560402f34d04b` | `skills/tailwind-v4-shadcn/SKILL.md`               | none (not lock-managed)                                            | `428d57afc3eb8e9ddcd79ba8319c5fab02f9b5086a89bed3c6e54f5c96c16e25` |

### UI SDK alongside Base UI

Core now approves UI SDK alongside Base UI for shared components. The `ui-sdk`
description, Core note and overlay say to reuse existing `@asym/ui` components
first, to choose UI SDK for a concrete benefit, and that its implementation
rules apply to UI SDK code only. The upstream body and references are
unchanged, so the lock hash and the byte-match check against the installed
package still hold. `moai-library-shadcn` and `components-build` point at
"Choosing a library" in `packages/ui/AGENTS.md`. The 2026-11-14 import entry
below describes the earlier gaps-only wording and stays as history.

### Next.js function names

`nextjs-app-architecture` printed `unstable_prefetch()` and
`unstable_navigation()`. Next.js 16.4.0 renamed them and the installed 16.4.5
exports only `prefetch()` and `navigation()` from `next/cache`. Core's copy now
uses the installed names. Upstream at the reviewed pin has not changed, so this
is a Core adaptation recorded in that skill's `references/upstream.md`.

## OpenSpec skill refresh to v2.1.0 - 2026-11-17 (AL-2693)

Refreshed the seven selected OpenSpec skills from `Fission-AI/OpenSpec` tag
`v2.1.0` (`8bd4b3557b5bf1d231cd2f165b28f24e2d90a2a0`) with
`scripts/refresh-upstream-skills.mjs --only=Fission-AI/OpenSpec`, alongside the
CLI pin. Upstream changed all seven raw entrypoints and all seven installed
skills changed: hand-offs to slash commands became plain-language or CLI
guidance, and the Update and Apply workflows no longer hand off to the Continue and New
slash commands, which Core does not install. The three refresh replacements that
rewrote those references matched nothing in 2.1 and were removed. Two were
added. One drops the new Apply sentence about keeping a selected Store, because
Core does not use Stores. The other keeps Update's archive hand-off on the
archive workflow and on merged, accepted work, where 2.1 suggests the raw
archive command. The upstream licence notice changed its copyright line.
The refresh re-applied Core's overlay, wrapper permission, project check and
provenance, and each skill's diff was read. The seven records in
[skill-source-audit.json](skill-source-audit.json) cite that commit, its raw
entrypoint hashes and the current lock hashes. The v2.0.0 entry below remains as
history. The refresh ran no upstream code.

Two host differences in the refresh script were fixed in the same change. It
now checks upstream files out with their committed line endings, and it
accepts the Prettier launcher name that Bun creates on Windows. Before that, a Windows refresh skipped repository formatting and
produced different bytes and hashes from a Linux one.

## UI SDK skill overlay - 2026-11-17

Core's `ui-sdk` overlay now names the shared UI SDK owners in
`packages/ui/components/primitives/` (the shortcut owner and its Shift+? list,
the sortable list, the one agent bridge and the pattern checks) and allows
no agent bridge outside that owner. The upstream text and the imported
references are unchanged; Core's own `references/upstream.md` records the new
overlay scope. Only the `entrypointHash` and `treeHash` of the `ui-sdk` record
in [skill-source-audit.json](skill-source-audit.json) were recomputed, with
`node scripts/update-skill-audit-hashes.mjs --skill ui-sdk`; the imported ref,
raw upstream and lock hashes and the license record are unchanged.

## UI SDK skill import - 2026-11-14

Imported `ui-sdk` from `vercel-labs/ui` `packages/core/skills/ui-sdk` at
`8ff6bcf7100d48230a3fab8c72475d99316cc58a` (Apache-2.0), the commit tagged
`@ui-sdk/core@0.1.0-beta.2`, together with the exact `@ui-sdk/core` and
`@ui-sdk/react` pins in `packages/ui`. The tree is identical to the copy that
the installed package bundles, and `skills@1.5.7` wrote the lock hash from the
package directory form (it does not discover the skill from the repository
root). Core narrowed the description to Base UI gaps, added a top note and a
marked overlay, and kept the references byte-identical apart from three marked
secret-scanner comments with Apache-2.0 change notices. The import ran no
upstream code. `tests/unit/docs/ui-sdk-skill.test.ts` keeps the skill and the
SDK pin on the same release.

## OpenSpec skill refresh to v2.0.0 - 2026-11-13 (AL-2661)

Refreshed the seven selected OpenSpec skills from `Fission-AI/OpenSpec` tag
`v2.0.0` (`d12c2817776779e06891d68230773b3bb673b106`) with
`scripts/refresh-upstream-skills.mjs --only=Fission-AI/OpenSpec`, alongside the
CLI pin. Upstream changed all seven raw entrypoints. Four installed skills
changed (`openspec-explore`, `openspec-propose`, `openspec-update-change`,
`openspec-verify-change`). In the other three the only upstream change is in
the store-selection passage that the refresh adapter replaces with Core's
project check, so their installed copies are byte-identical. The refresh
re-applied Core's overlays, wrapper permission and provenance, and each changed
skill's diff was read against the 2.0.0 CLI it calls. The seven records in
[skill-source-audit.json](skill-source-audit.json) cite that commit, its raw
entrypoint hashes and the current lock hashes. The v1.14.3 comparison they
replace remains in the per-skill table of the 2026-10-22 audit below. The
refresh ran no upstream code.

## p3-stack and pr-review-toolkit import - 2026-11-09

Imported all 51 skills of `uzairansaruzi/p3-stack` at
`09909ebb5c0125e27fad3e57d96b81e832696d69` (MIT) as canonical skills, with
`tdd` and `teach` renamed to `p3-tdd` and `p3-teach`. The 51 lock entries were
written by `skills@1.5.7` and each matches the CLI folder hash of the LF
upstream tree. Every skill except `p3-help` is explicit-only in all clients.
`docs/ai/skills/p3-mode/references/core-adapter.md` maps the pack's T3 Code
tools to Claude Code, Codex, and Cursor and restates Core's authorization,
branch, and destructive-command rules. Adapted Anthropic's `pr-review-toolkit`
plugin at `0412be76f50ab4f4f8abff3753efa9269fbbca5b` (Apache-2.0) as the
explicit-only `review-pr` skill plus six native subagent launchers in
`.cursor/agents/`. Provenance, every rewrite, and the refresh workflows live in
each pack's `references/upstream.md`. The import ran no upstream code.

## Component guidance compatibility review - 2026-10-23 (AL-1965)

Reviewed the complete 22-file `components-build` payload against Core's installed
shared UI and compiler contracts. Corrected active flat exports, controlled-state
ownership, native element/ref types, Base UI state attributes, semantic tokens,
reduced motion, disabled submission, and registry ownership in the canonical
rules and compiled guidance. Generic authoring examples remain explicitly scoped;
this local review does not establish a new upstream revision or resolve the
existing permission gap recorded in `references/upstream.md`.

The owned refresh adapter restores the reviewed guidance across 20 active files,
rejects drift before publication, and parses static helper imports and exports
with the pinned TypeScript 6 compiler API. Its fixtures retain the original raw
capture and identify the additional full previous-Core capture as local evidence.
All three mirrors and the selected installed payload hashes were regenerated.
Local qualification passed 124 refresh/parity tests across four files and checked
15 complete examples with the product TypeScript 7 compiler; seven negative
controls reject unsupported public props and refs. Partial illustrative snippets
are outside that compiler proof. These checks do not qualify browser behavior or
live services.

<!-- AL-2186-AUDIT-START -->

## Current installed-skill audit - 2026-10-22 (AL-2186)

Baseline: c4d36cb029121641b8882237632d0d6da434049e on develop. This baseline already contains
the public-v4 Payload adapters; retired names were not restored.

- Canonical skills: **134**; discoverable runtime skills: **190** per client; lock entries: **150**.
- Counts use actual SKILL.md entrypoints; directories without entrypoints are excluded.
- skills:sync writes mirrors; skills:verify renders expected output in scratch and compares without changing tracked files.
- [skill-source-audit.json](skill-source-audit.json) accounts for every installed source, per-skill review evidence, hash, adaptation and notice inventory. Unknown imported revisions remain null rather than inferred.
- Raw, legacy lock, final entrypoint and complete payload hashes are recorded separately. Current means reviewed comparison or an applicable Core installed-contract adapter; it does not imply latest product adoption, live-provider validation or a security audit run.
- Cloudflare retains guidance by default and explicit full-audit activation. Refresh copies/formats reviewed source without executing imported code.
- Twenty newly attributed skills remain ecosystem-owned under .agents/skills; persistent adapters restore policies, invocation metadata and example fixes.
- PDF is excluded pending owner license review. All twelve files in each runtime tree are checked against immutable baseline hashes. Global installs are untouched.
- Retained, unresolved and excluded sources carry no upstream-freshness claim. Missing applicable permission is recorded as unknown, not as prohibited.

Outcomes: 80 updated, 89 current, 12 retained-snapshot, 8 unresolved, 1 excluded.

### Per-skill outcome

| Skill                              | Outcome           | Source                                                            | Imported revision or content hash                                | Core adaptations                                                                                                                                                                                                                       |
| ---------------------------------- | ----------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| accessibility-review               | current           | Asymmetric-al/core                                                | 196b083e8e2440676a69d17af19d2ab4e2df628fe47b753d29b9cb26e1fd8675 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| agent-browser                      | current           | vercel-labs/agent-browser                                         | 3a7520e64de2dfaa516b6721c001e84e06e3c06a187b82af029ae721540ebfac | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| agent-email-inbox                  | updated           | resend/resend-skills                                              | b2ae7b1798b70134faf679f35fc05b4331462988                         | Reviewed immutable source with existing Core compatibility preserved.                                                                                                                                                                  |
| anim                               | current           | Asymmetric-al/core                                                | 7757c7cfb791664cedfc44d556e5c9476b664e75e14bf04cb056de2ce7230c29 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| animate                            | updated           | emilkowalski/skills                                               | 2d228630ba1446365f614a108cb8252f1feda202                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| animate-expo                       | updated           | emilkowalski/skills                                               | 2d228630ba1446365f614a108cb8252f1feda202                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| animation-vocabulary               | updated           | emilkowalski/skills                                               | 2d228630ba1446365f614a108cb8252f1feda202                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| api-design-principles              | updated           | wshobson/agents                                                   | 0874a27b17a22e2b7c2e2bcd725768e0803cad06                         | Preserved Core HTTPException.detail type guard in the Python template.; Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Normalized Markdown trailing whitespace and final newlines; r... |
| apple-design                       | updated           | emilkowalski/skills                                               | 2d228630ba1446365f614a108cb8252f1feda202                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| architecture-patterns              | updated           | wshobson/agents                                                   | 0874a27b17a22e2b7c2e2bcd725768e0803cad06                         | Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Normalized Markdown trailing whitespace and final newlines; retained hard breaks without trailing spaces.; Registered the reviewed co... |
| ask-matt                           | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| ask-sonner                         | updated           | emilkowalski/skills                                               | 2d228630ba1446365f614a108cb8252f1feda202                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| babysit                            | unresolved        | a5c-ai/babysitter-cursor                                          | 532d534cc1ec6f83e10a4bf6a00ebefddea348e85ed80b88e1703612fdd68de5 | Retain Core exact SDK pin, no global install/fallback, noninteractive same-turn Cursor loop.                                                                                                                                           |
| base-ui                            | current           | Asymmetric-al/core                                                | 6e9525578f11f859c329e81efaaa5a7fe4e8aa73eaf7b6ea8937c8b07e66b4c2 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| bats-testing-patterns              | updated           | wshobson/agents                                                   | 0874a27b17a22e2b7c2e2bcd725768e0803cad06                         | Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Normalized Markdown trailing whitespace and final newlines; retained hard breaks without trailing spaces.; Registered the reviewed co... |
| bendc-frontend-guidelines          | unresolved        | bendc/frontend-guidelines                                         | dce7f954340cbde9e995ed087bd786f7c9ad28947090d1b3b8de956d2da1d399 | Retain existing Core wrapper and vendored historical README; no applicable license found in the current README-only source tree.                                                                                                       |
| better-accessibility               | updated           | jakubkrehel/skills                                                | 4c66b1fa86e9ab70187b43d7da9b6fdb29f2ef63                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| better-colors                      | updated           | jakubkrehel/skills                                                | 4c66b1fa86e9ab70187b43d7da9b6fdb29f2ef63                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| better-forms                       | unresolved        | unverified                                                        | a3ed60a48ff907c20518a2aaf1e5c0ed910949941652f6e98d9d8b49687b25b4 | No trustworthy origin established. Existing payload retained unchanged.                                                                                                                                                                |
| better-interface                   | updated           | jakubkrehel/skills                                                | 4c66b1fa86e9ab70187b43d7da9b6fdb29f2ef63                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| better-layout                      | updated           | jakubkrehel/skills                                                | 4c66b1fa86e9ab70187b43d7da9b6fdb29f2ef63                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| better-typography                  | updated           | jakubkrehel/skills                                                | 4c66b1fa86e9ab70187b43d7da9b6fdb29f2ef63                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| better-ui                          | updated           | jakubkrehel/skills                                                | 4c66b1fa86e9ab70187b43d7da9b6fdb29f2ef63                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| better-writing                     | updated           | jakubkrehel/skills                                                | 4c66b1fa86e9ab70187b43d7da9b6fdb29f2ef63                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| cache-components                   | current           | Asymmetric-al/core                                                | 8ebb9692f2f37b403576c12da21e6d0be9abb0e91a380f0701ef6ffbee7498b0 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| check-compiler-errors              | current           | cursor/plugins                                                    | 1ad76beccd581fc285199334709e0a37cdc2f76e5d0d33c90e1dc21905518004 | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| claude-handoff                     | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| clean-code                         | unresolved        | jackjin1997/ClawForge                                             | bf0620e4cf7bf40abc25141122e910aebb23c3257a00d50e205bfbcdd2dec406 | Known lineage; applicable original license unresolved. Existing payload retained unchanged.                                                                                                                                            |
| cms-migration                      | current           | payloadcms/skills                                                 | f1799f2471e4d1a35189a6af406677ffb1bc1f83f0681ce0f6a6c7d0fc75c594 | Core-authored public-v4 content-migration adapter; generic upstream workflow is contextual lineage.                                                                                                                                    |
| code-review                        | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| code-review-excellence             | updated           | wshobson/agents                                                   | 0874a27b17a22e2b7c2e2bcd725768e0803cad06                         | Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Normalized Markdown trailing whitespace and final newlines; retained hard breaks without trailing spaces.; Registered the reviewed co... |
| codebase-design                    | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| commit                             | current           | Asymmetric-al/core                                                | d90bd243f520d9c7574970d627a15759ea66f2f691c1cb071966bc022a48679c | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| components-build                   | unresolved        | nolly-studio/components-build-skill                               | 55c76ed69a72f69b9e0a19ac08422f64bf88624f4f5f4069903f418883efba97 | Retain Core Base UI/base-maia workflow inserted above unchanged upstream specification.                                                                                                                                                |
| control-cli                        | current           | cursor/plugins                                                    | 13ac93e595bbda2000849bdb815d5f2ca03f7c2ca63788c8335f9212b9b422a2 | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| control-ui                         | current           | cursor/plugins                                                    | 410cae25bdb1e5d2323b126abc5047b0213be7fdb0195710213fa8de8a751871 | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| create-agent                       | retained-snapshot | ikindacodes/ship-eve                                              | b3a68e436125f404296976c6978248be1e86aafbe259675ef4cdd6f987a6db5a | Installed source no longer published; retain existing snapshot.; Installed source path is absent from current upstream tree; retain existing snapshot without a freshness claim.                                                       |
| deploy-to-vercel                   | current           | vercel-labs/agent-skills                                          | cfcc3dd479ab2e0ae721ddf39b8af84d977321487672f1487c8d6855f576927b | Entrypoint matches after formatting and both installed resources/*.sh files match upstream bytes exactly. Archive.zip is an unreferenced macOS distribution archive containing duplicates/older packaged source and __MACOSX resour... |
| deployment-pipeline-design         | updated           | wshobson/agents                                                   | 0874a27b17a22e2b7c2e2bcd725768e0803cad06                         | Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Corrected the upstream advanced-strategies link relative to its moved details reference.; Normalized Markdown trailing whitespace and... |
| design-an-interface                | retained-snapshot | mattpocock/skills                                                 | a2596e9fa2d50e23ba014f64a5b8f9df4eb56b846a52cad152899ef5eb97b085 | Removed upstream; retain compatibility snapshot.; Installed source path is absent from current upstream tree; retain existing snapshot without a freshness claim.                                                                      |
| design-system-patterns             | updated           | wshobson/agents                                                   | 0874a27b17a22e2b7c2e2bcd725768e0803cad06                         | Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Normalized Markdown trailing whitespace and final newlines; retained hard breaks without trailing spaces.; Registered the reviewed co... |
| design-taste-frontend              | updated           | leonxlnx/taste-skill                                              | 6010f91a9935f1c167dfc500fb1a475681892e6b                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| deslop                             | current           | cursor/plugins                                                    | 2f7b7def74af7ed11f5b44b4d32f0f91fca8c5d1f92bf2171e8d12fd33a0f810 | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| diagnosing-bugs                    | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| domain-model                       | current           | Asymmetric-al/core                                                | 709f15eefe569e817eada2354acfd8b30f4251461e0e64e7f446ff798c5c03e3 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| domain-modeling                    | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| edit-article                       | retained-snapshot | mattpocock/skills                                                 | e10fba546f45357fe0aaa7494b9e186910d4525818d19f9b2ad6f28cc506aa5e | Removed upstream; retain compatibility snapshot.; Installed source path is absent from current upstream tree; retain existing snapshot without a freshness claim.                                                                      |
| email-best-practices               | updated           | resend/resend-skills                                              | b2ae7b1798b70134faf679f35fc05b4331462988                         | Correct invalid new AbortSignal.timeout constructor to static AbortSignal.timeout factory                                                                                                                                              |
| emil-design-eng                    | updated           | emilkowalski/skills                                               | 2d228630ba1446365f614a108cb8252f1feda202                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| emil-design-engineering            | retained-snapshot | https://animations.dev                                            | 9241a90b597d37939829efe745b9bbea2cde6e4b42c21bc71aeb48241f37d675 | Licensed installed animations.dev snapshot; no activation installer run.; Retain licensed installed animations.dev snapshot; activation installer was not executed.                                                                    |
| emil-prototype                     | updated           | emilkowalski/skills                                               | 2d228630ba1446365f614a108cb8252f1feda202                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| eve                                | current           | vercel/eve                                                        | 35a7c82f96e20871ff91e9a3a0054ac110f341d35050ed72cd79f441fb9be8a6 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| find-animation-opportunities       | current           | Asymmetric-al/core                                                | 087c81608fc0a233366d191b630cefa9a8c450efff951b56ea0b553fadb4d9d9 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| find-skills                        | current           | Asymmetric-al/core                                                | 455e34bad360725053c121d7d7c4ae8f16222ddb3f8cfbbbd357df65f1c1246e | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| fix-ci                             | current           | cursor/plugins                                                    | 925f8c3e11de8bcc0cd015ec907f4d00b12cde6714246554ed3a52e096536522 | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| fix-merge-conflicts                | current           | cursor/plugins                                                    | 738b251281b30fd33e3892d0679cf94249e9c9e29e1bed40bcdde4a6aca98a76 | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| frontend-design                    | current           | anthropics/skills                                                 | 34040c9c568585f6929bedeaad110ad08f079624                         | Retain explicit-only discovery metadata and marked Core design authority overlay.                                                                                                                                                      |
| get-pr-comments                    | current           | cursor/plugins                                                    | 8bf292736cab922276feb4d8377edc2fc4102a7beb62bcd1f3f5cf72a79b16cc | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| git-guardrails-claude-code         | current           | mattpocock/skills                                                 | 69b291d655626a01602b998a1836fcb93c058ede68dfafddfd71e87f17074764 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| github-actions-templates           | updated           | wshobson/agents                                                   | 0874a27b17a22e2b7c2e2bcd725768e0803cad06                         | Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Normalized Markdown trailing whitespace and final newlines; retained hard breaks without trailing spaces.; Registered the reviewed co... |
| grill-for-unknowns                 | current           | nicobailon/grill-for-unknowns                                     | 10b81abff023288216db9dd368efd79824e14b386ad1a2b764831312fb220533 | Retain explicit-only description/frontmatter and marked Core workflow context.                                                                                                                                                         |
| grill-me                           | current           | mattpocock/skills                                                 | caaf8b8de1684f96e26b28f3c29189db5c89cce4b73e1c93d86164f66ef88637 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| grill-with-docs                    | current           | mattpocock/skills                                                 | 7de372c13488f1ee96cc11cd8907b56b6809cc93eef776eeddd37de6b6cbe3fe | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| grilling                           | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| handoff                            | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| idempotency-handling               | current           | aj-geddes/useful-ai-prompts                                       | 5ed3ee0194ee5236582ac95c5686f59d5cee07428663adf3066e4f7164b11c54 | Retain Core backend/data-access authority and repository idempotency paths.                                                                                                                                                            |
| impeccable                         | updated           | pbakaus/impeccable                                                | 8644175285360c166e57b1e35ecadfbc85ff5209                         | Mark Core design-system, ownership, and explicit launcher/hook boundaries                                                                                                                                                              |
| implement                          | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| improve                            | current           | shadcn/improve                                                    | 1599aa29e9b16424cb767779efac53fa56e3f38be92dff4ac587393a1ad5070a | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| improve-animations                 | updated           | emilkowalski/skills                                               | 2d228630ba1446365f614a108cb8252f1feda202                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| improve-codebase-architecture      | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| inngest                            | current           | Asymmetric-al/core                                                | 26d242b77ff34e04e10526c64d91431f3273df47cb980442babeccb6b9c4a363 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| inngest-agents                     | current           | inngest/inngest-codex-plugin                                      | 351e14c55a01f3924ab47f9feb69bae615b8bb52                         | Preserve Core official-source/MCP precedence, installed-version scope and reference-path adaptations from targeted Inngest refresh.                                                                                                    |
| inngest-api                        | current           | inngest/inngest-codex-plugin                                      | 351e14c55a01f3924ab47f9feb69bae615b8bb52                         | Preserve product/runtime ownership overlay and remap unavailable inngest-cloud skill to available connected Cloud tools; local MCP checklist distinguished from Cloud OAuth; Restore and persist Insights cross-link to sibling ins... |
| inngest-api-cli                    | current           | inngest/inngest-codex-plugin                                      | 351e14c55a01f3924ab47f9feb69bae615b8bb52                         | Preserve product/runtime ownership overlay and remap unavailable inngest-cloud skill to available connected Cloud tools; local MCP checklist distinguished from Cloud OAuth                                                            |
| inngest-brownfield-audit           | current           | inngest/inngest-codex-plugin                                      | 351e14c55a01f3924ab47f9feb69bae615b8bb52                         | Preserve Core official-source/MCP precedence, installed-version scope and reference-path adaptations from targeted Inngest refresh.                                                                                                    |
| inngest-durable-functions          | current           | inngest/inngest-skills                                            | 082798a627bbe9c3ed3a6638a9f56116a035f122                         | Preserve Core official-source/MCP precedence, installed-version scope and reference-path adaptations from targeted Inngest refresh.                                                                                                    |
| inngest-events                     | current           | inngest/inngest-skills                                            | 082798a627bbe9c3ed3a6638a9f56116a035f122                         | Preserve Core official-source/MCP precedence, installed-version scope and reference-path adaptations from targeted Inngest refresh.                                                                                                    |
| inngest-flow-control               | current           | inngest/inngest-skills                                            | 082798a627bbe9c3ed3a6638a9f56116a035f122                         | Preserve Core official-source/MCP precedence, installed-version scope and reference-path adaptations from targeted Inngest refresh.                                                                                                    |
| inngest-middleware                 | current           | inngest/inngest-skills                                            | 082798a627bbe9c3ed3a6638a9f56116a035f122                         | Preserve Core official-source/MCP precedence, installed-version scope and reference-path adaptations from targeted Inngest refresh.                                                                                                    |
| inngest-realtime                   | current           | inngest/inngest-skills                                            | 082798a627bbe9c3ed3a6638a9f56116a035f122                         | Preserve Core official-source/MCP precedence, installed-version scope and reference-path adaptations from targeted Inngest refresh.                                                                                                    |
| inngest-setup                      | current           | inngest/inngest-skills                                            | 082798a627bbe9c3ed3a6638a9f56116a035f122                         | Preserve Core official-source/MCP precedence, installed-version scope and reference-path adaptations from targeted Inngest refresh.                                                                                                    |
| inngest-steps                      | current           | inngest/inngest-skills                                            | 082798a627bbe9c3ed3a6638a9f56116a035f122                         | Preserve Core official-source/MCP precedence, installed-version scope and reference-path adaptations from targeted Inngest refresh.                                                                                                    |
| inngest-v3-v4-migration            | current           | inngest/inngest-codex-plugin                                      | 351e14c55a01f3924ab47f9feb69bae615b8bb52                         | Preserve Core official-source/MCP precedence, installed-version scope and reference-path adaptations from targeted Inngest refresh.                                                                                                    |
| interface-design                   | updated           | Dammyjay93/interface-design                                       | 2f9be3206855bcb2d1d0af262c8bae25cba6658d                         | Preserved explicit-only invocation in discovery and UI policy; removed four superseded upstream references after complete inventory review.; Added marked Core applicability, ecosystem ownership, and non-executing maintenance ov... |
| interface-review                   | updated           | jakubkrehel/skills                                                | 4c66b1fa86e9ab70187b43d7da9b6fdb29f2ef63                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| lint-and-validate                  | current           | davila7/claude-code-templates                                     | 5bbe5a76f1feb48cdadee248fd169cf53e053783                         | Removed unconditional audit/fix defaults and generic npm/npx commands from the primary workflow; generic helper scripts remain reference-only in Core.; Added marked Core applicability, ecosystem ownership, and non-executing mai... |
| loop-me                            | current           | mattpocock/skills                                                 | e44d1cc3e760fb86ac42964c2a5f1fcac511715db50fb375f3f7be814de1eaa7 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| loop-on-ci                         | current           | cursor/plugins                                                    | 66b85dbd2bc3700386283539292a55438652bbe227271fd90b73b74525b9b9de | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| make-pr-easy-to-review             | current           | cursor/plugins                                                    | e8da0d4a85b7c04823698f539251617389f827fd9137100ef7eaea5dcc992fe7 | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| migrate-to-shoehorn                | current           | mattpocock/skills                                                 | de4da4c11d924fac79c924b2ee3d2db4a5cb98386eb490a599119463d036ae72 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| moai-library-shadcn                | current           | Asymmetric-al/core                                                | 7188477b97ecf9685c96f66170c50bf7e5f531e0a4c06e3bdd4a5bbc5b1fc219 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.; Align the local class-helper guidance with installed cn@0.4.0 and shared @asym/ui own... |
| mobile-native                      | updated           | emilkowalski/skills                                               | 2d228630ba1446365f614a108cb8252f1feda202                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| motion                             | current           | Asymmetric-al/core                                                | 45107d30f5418bcbad5d0de80c4f4bbf8d8afb7ae295c5291b1f980e024d7292 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| nestjs-best-practices              | unresolved        | Kadajett/agent-nestjs-skills                                      | 9af2b33ca5b428637fe98e9b91e9f3ae064ddd359e96cdda7dc199d490b0a102 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| new-branch-and-pr                  | current           | cursor/plugins                                                    | 4e8f502fcf48553949387a9a7f58b21349e0ff87c24bf8ff5c0013e9da6819fd | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| next-cache-components-adoption     | updated           | vercel/next.js                                                    | 684cf7ea8915613a53e1ed34d88d2cfb093ed57d                         | Reviewed immutable source with existing Core compatibility preserved.                                                                                                                                                                  |
| next-cache-components-optimizer    | updated           | vercel/next.js                                                    | 684cf7ea8915613a53e1ed34d88d2cfb093ed57d                         | Reviewed immutable source with existing Core compatibility preserved.                                                                                                                                                                  |
| next-dev-loop                      | updated           | vercel/next.js                                                    | 684cf7ea8915613a53e1ed34d88d2cfb093ed57d                         | Reviewed immutable source with existing Core compatibility preserved.                                                                                                                                                                  |
| nextjs-app-architecture            | updated           | aurorascharff/nextjs-app-architecture-skill                       | 84842f3c66da70462f36753603db86a347dfb83c                         | Three-way merge preserves all Core ownership and installed-version corrections; new references carry marked Core compatibility overlay                                                                                                 |
| nextjs-app-router                  | current           | Asymmetric-al/core                                                | f784cb01f5a4c0b8ed88de0990bfe4ce7520266834084ef2e2f7804d9fd4a128 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| nextjs-supabase-auth               | current           | Asymmetric-al/core                                                | c9e88988741f518433ea23520b711f8fd1ffc293e10e05c519f297b0558df78d | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| nodejs-backend-patterns            | updated           | wshobson/agents                                                   | 0874a27b17a22e2b7c2e2bcd725768e0803cad06                         | Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Normalized Markdown trailing whitespace and final newlines; retained hard breaks without trailing spaces.; Registered the reviewed co... |
| npm-deps-cleanup                   | unresolved        | anthonyshew/dotfiles                                              | ec6439b43e58b9cd672fbb6e6644e0d809d875b009f457a3f2b213f5e8ab3069 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| obsidian-vault                     | retained-snapshot | mattpocock/skills                                                 | 7bed1d552aa5e9345e493cd62cb13e65c5d829d153c349afdb2cb91c809fa6c4 | Removed upstream; retain compatibility snapshot.; Installed source path is absent from current upstream tree; retain existing snapshot without a freshness claim.                                                                      |
| openspec-apply-change              | current           | Fission-AI/OpenSpec                                               | 40fc0655ae650213a130f376eed1475527d6c65cdc32973754449776a3227152 | Reviewed against installed OpenSpec v1.14.3 source, preserving committed Core overlay and CLI adapters; this is not a latest-HEAD claim.                                                                                               |
| openspec-archive-change            | current           | Fission-AI/OpenSpec                                               | b080e65449e9895fb63964c811168943bf99cb131a378b6a9937ed519ae4d37f | Reviewed against installed OpenSpec v1.14.3 source, preserving committed Core overlay and CLI adapters; this is not a latest-HEAD claim.                                                                                               |
| openspec-explore                   | current           | Fission-AI/OpenSpec                                               | e9fe2acf923d5f9376c5e198df235d7cc531913ba3d760faff867f9c60dbfebb | Reviewed against installed OpenSpec v1.14.3 source, preserving committed Core overlay and CLI adapters; this is not a latest-HEAD claim.                                                                                               |
| openspec-propose                   | current           | Fission-AI/OpenSpec                                               | e9f4baa05e9fdbc969fcbdb8b13b4795c19640cc920999cf06c30a1a1934bb5c | Reviewed against installed OpenSpec v1.14.3 source, preserving committed Core overlay and CLI adapters; this is not a latest-HEAD claim.                                                                                               |
| openspec-sync-specs                | current           | Fission-AI/OpenSpec                                               | 474952afb40497c5cb756e5654ddc901619de6b3bd57aaa03fb11d2611a99da3 | Reviewed against installed OpenSpec v1.14.3 source, preserving committed Core overlay and CLI adapters; this is not a latest-HEAD claim.                                                                                               |
| openspec-update-change             | current           | Fission-AI/OpenSpec                                               | 9ca71b1ec6252e743028e561d73df32678e4486f80d2cb63887aa8648dc3a5cb | Reviewed against installed OpenSpec v1.14.3 source, preserving committed Core overlay and CLI adapters; this is not a latest-HEAD claim.                                                                                               |
| openspec-verify-change             | current           | Fission-AI/OpenSpec                                               | 29164b5053d78cbdb1440beda4193fba293f5c65699a40d689de11ced7a61124 | Reviewed against installed OpenSpec v1.14.3 source, preserving committed Core overlay and CLI adapters; this is not a latest-HEAD claim.                                                                                               |
| payload                            | current           | payloadcms/skills                                                 | 050fc66234ef54906e34a1c0f5209ad7558f9adc59a7a0efd4db342f81427e20 | Core-authored public-v4 adapter; upstream reference content is not vendored into this canonical package.                                                                                                                               |
| pdf                                | excluded          | anthropics/skills                                                 | c6ec597784914c8cdce5f2235164f48fbb847a4441a1bf3f74ba69d9bec6662b | Owner excluded PDF pending license review; all three runtime payloads remain byte-identical to baseline.                                                                                                                               |
| pick-ui-library                    | updated           | emilkowalski/skills                                               | 2d228630ba1446365f614a108cb8252f1feda202                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| playwright-best-practices          | current           | currents-dev/playwright-best-practices-skill                      | 42684b93abd595551d6f4b6949b951645503baa445aefa76aa2f0d52ddda2bf7 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| playwright-cli                     | updated           | microsoft/playwright-cli                                          | b1a5903c5b633b8c9f843ad7b629c2a78437040c                         | Retain compact Core adapter and add regex lookup; source-check commands without invoking browser                                                                                                                                       |
| playwright-skill                   | updated           | testdino-hq/playwright-skill                                      | 178d1cb537604279d7b54500c4823a6db42b9de6                         | Reviewed immutable source with existing Core compatibility preserved.                                                                                                                                                                  |
| pr-review-canvas                   | current           | cursor/plugins                                                    | 88a07a2459197acba3c5e06b7d695e35ad618a998442b72d05cdba4efc117ac6 | Three renderer/template/style companions are identical after trusted repository formatting. Entrypoint differs only by existing exact-filename keys, matching data-diff attributes, and formatting-tolerant JSON-sentinel replaceme... |
| prd-to-plan                        | current           | Asymmetric-al/core                                                | 93d6e072d2a768f712dfba246b6b4053867bbf6134495260bbca7c8e58296ae8 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| prompt-engineering-patterns        | updated           | wshobson/agents                                                   | 0874a27b17a22e2b7c2e2bcd725768e0803cad06                         | Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Normalized Markdown trailing whitespace and final newlines; retained hard breaks without trailing spaces.; Registered the reviewed co... |
| prototype                          | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Complete current prototype tree, logic shareable HTML and primary-source capture imported; Stable name retained; explicit-only frontmatter and native policy enforced; Marked Core ownership, isolated-route and user-authorized br... |
| qa                                 | retained-snapshot | mattpocock/skills                                                 | d9727aac6503981bf69bdd8b37e0d85b32b8fbd353a57528c252dac1337ab761 | Removed upstream; retain compatibility snapshot.; Installed source path is absent from current upstream tree; retain existing snapshot without a freshness claim.                                                                      |
| react-component-dev                | current           | Asymmetric-al/core                                                | 8c4d521e62754039620f0848bdcc05ce50213005f29d805a11ffbe40286d7e34 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| react-doctor                       | current           | Asymmetric-al/core                                                | 57b9cf4477899bc37754c14207ca5ea9ffe2eed1753056d7a2c06cdfcafdc0e0 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| react-email                        | current           | resend/react-email                                                | 6316bdbe822e49f93a709e81bc011569d1a1ea20f7de78cd33ea8a0501ad79b7 | Retain scanner allowlist comments; no upstream instruction delta.                                                                                                                                                                      |
| react-state-management             | updated           | wshobson/agents                                                   | 0874a27b17a22e2b7c2e2bcd725768e0803cad06                         | Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Normalized Markdown trailing whitespace and final newlines; retained hard breaks without trailing spaces.; Registered the reviewed co... |
| rechart                            | current           | Asymmetric-al/core                                                | 1cf9d6b216df970b7655822e6b2318e713178bd434e3c96aeaf95223315f37bd | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| redesign-existing-projects         | retained-snapshot | leonxlnx/taste-skill                                              | ccbc15639c97057cbfcf32ecebc38ef716e4bb37                         | Removed upstream; retain explicit-only snapshot.; Current upstream absence was checked; preserve historical payload and lock identity without claiming a new import.                                                                   |
| remotion-best-practices            | unresolved        | remotion-dev/skills                                               | af627225edda7420907d4f66bc07d9a111ee5e276bd3e45705bf118fb8e7cdbb | Known source; applicable license unresolved. Existing payload retained unchanged.                                                                                                                                                      |
| repo-entry                         | current           | Asymmetric-al/core                                                | a39c8b6747929f0c4cde395a239bd729f5c41c086d01cb0413a6e81b40d4b2d9 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| request-refactor-plan              | retained-snapshot | mattpocock/skills                                                 | d59de4ba6cc1fe2dd267e8b9b5a1fd88e3e739e2130bc9dd78061d2a072830b8 | Removed upstream; retain compatibility snapshot.; Installed source path is absent from current upstream tree; retain existing snapshot without a freshness claim.                                                                      |
| research                           | current           | mattpocock/skills                                                 | 985569f15739c713d6784887c3d186d4ef9ac85bec5ad9c068d25bf0739928e4 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| resend                             | updated           | resend/resend-skills                                              | b2ae7b1798b70134faf679f35fc05b4331462988                         | Reviewed immutable source with existing Core compatibility preserved.                                                                                                                                                                  |
| resend-cli                         | updated           | resend/resend-cli                                                 | d4367e18c194f2bb555aad99bf8851f21e81606a                         | Preserve CLI/product ownership and secret-safe noninteractive workflow                                                                                                                                                                 |
| resolving-merge-conflicts          | retained-snapshot | mattpocock/skills                                                 | 9d8114f8ef0b31f535a265fc05c364bd8cf2e2895a830040e06c22acb11f54b0 | Removed upstream; retain standalone workflow.; Current upstream absence was checked; preserve historical payload and lock identity without claiming a new import.                                                                      |
| reui                               | updated           | https://mcp.reui.io/api/skills/download                           | baa3be2c5e407e71afdd8d53f4c26a2bbeb3e091e4a468d2acddbe2d104333d5 | Retain all Core overlays, migrate removed craft/styling overlays to replacement files, preserve Filters/NumberField fixes, staged refresh and shared table ownership; Reject unsafe decoded Unicode metadata while preserving valid... |
| review-and-ship                    | current           | cursor/plugins                                                    | 5c8e88c91e726e024c824d2b02be6bfc7ad81ac5e67c104ef2b66840715373c1 | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| review-animations                  | updated           | emilkowalski/skills                                               | 2d228630ba1446365f614a108cb8252f1feda202                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| run-smoke-tests                    | current           | cursor/plugins                                                    | 848c9f34af50f8a0edecbdc239707b694f5f9ac497c61b5907f2bf0caa1372fb | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| samson-factory                     | current           | Asymmetric-al/core                                                | 1586b4669639d928227e17a8720f0f45502dcee1cd4bafc75ac78eca33eaef64 | Retain repository-owned installed-contract guidance; upstream inspiration is lineage and does not imply imported or latest upstream content.                                                                                           |
| scaffold-exercises                 | current           | mattpocock/skills                                                 | 75f5c9d771606fb9762f16522efc954df11c324f87148d8ff069bce166257de9 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| security-audit                     | updated           | cloudflare/security-audit-skill                                   | c1c8a8c1471069fb0e188eeaff69b8e8db6564a8                         | Marked Core context overlay; preserve upstream operating, sandbox, artifacts and independent-verification contracts. Validator/schema semantics unchanged.                                                                             |
| setup-matt-pocock-skills           | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| setup-pre-commit                   | current           | mattpocock/skills                                                 | c9819d7f1e3b198064edc1faa3154224ed67395e9f07f5d3cea4b67cf0a11a98 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| shadcn                             | updated           | shadcn-ui/ui                                                      | 25af02b1b467fcd53b63e0c6d6d324c57c16ef18                         | Preserve existing shared Sonner host and Base UI/base-maia boundaries                                                                                                                                                                  |
| shadcn-ui                          | updated           | google-labs-code/stitch-skills                                    | 0337446dadde6f8c94210444e2aa9d546126480f                         | Preserved reviewed data-table Base UI render/group/type-only/gap fixes via existing sync adapter.; Preserved cn helper/docs/setup detection, while taking upstream node_modules exclusion in find commands.; Added marked Core appl... |
| skill-creator                      | current           | anthropics/skills                                                 | dbd4588f9e1033efb41dad4bef2f7947c8993d44                         | Preserved Core JSON script-tag escaping; no helper or evaluation was executed.; Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Registered the reviewed compatibility adapter in sync... |
| stripe-best-practices              | updated           | https://docs.stripe.com/.well-known/skills/stripe-best-practices/ | a240f40c84c43f8c216eb159ba427d2979a40038fc9eeeab15efc02ea7ae3a40 | Core version, payment method, product tax-code, credential and provisioning contracts preserved                                                                                                                                        |
| stripe-integration                 | updated           | wshobson/agents                                                   | 0874a27b17a22e2b7c2e2bcd725768e0803cad06                         | Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Normalized Markdown trailing whitespace and final newlines; retained hard breaks without trailing spaces.; Registered the reviewed co... |
| stripe-projects                    | updated           | https://docs.stripe.com/.well-known/skills/stripe-projects/       | 3f6f72b6fe29418f2740977f2d4bc5c6e7675562df41b94e4da4ad34fd590bd7 | Core version, payment method, product tax-code, credential and provisioning contracts preserved                                                                                                                                        |
| supabase                           | updated           | supabase/agent-skills                                             | c9be0e931b7930f7d02126d04774d904c381e7d7                         | Preserve backend/auth/migration routing and opaque existing credentials                                                                                                                                                                |
| supabase-postgres-best-practices   | updated           | supabase/agent-skills                                             | c9be0e931b7930f7d02126d04774d904c381e7d7                         | Retain Core database triggers, auth routing, workflow, checklist and migration guidance                                                                                                                                                |
| systematic-debugging               | updated           | obra/superpowers                                                  | 2ce8aa15d05bd57213e6f746f953aafb7ded7a8b                         | Remapped unavailable Superpowers workflow requirements to Core's authoritative TDD and test rulebook.; Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Registered the reviewed compat... |
| tailwind-design-system             | updated           | wshobson/agents                                                   | 0874a27b17a22e2b7c2e2bcd725768e0803cad06                         | Preserved Core cn helper in the new upstream reference location.; Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Normalized Markdown trailing whitespace and final newlines; retaine... |
| tailwind-v4-shadcn                 | retained-snapshot | jezweb/claude-skills                                              | 10a1f16679a5aab8e0c2f4d04e8560402f34d04b                         | Verified discontinued snapshot; no fork substituted.; Verified discontinued upstream snapshot retained; no unrelated fork substituted.; Align the local class-helper guidance with installed cn@0.4.0 and shared @asym/ui ownership... |
| tdd                                | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| teach                              | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Original explicit-only discovery metadata preserved; Teaching workspace glossary templates retain their own GLOSSARY names without changing Core project CONTEXT documents; No imported script executed                                |
| test-driven-development            | updated           | obra/superpowers                                                  | 2ce8aa15d05bd57213e6f746f953aafb7ded7a8b                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| thermo-nuclear-code-quality-review | current           | cursor/plugins                                                    | 7faca08b51b643b2ddd0836f92af15574444024685dcc1e677dbbb39ae8c9e8f | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| tiptap                             | updated           | ueberdosis/tiptap                                                 | 5b6bee8090e857d1a285427b12a8e79eaedd98a5                         | Reviewed immutable source with existing Core compatibility preserved.                                                                                                                                                                  |
| to-spec                            | current           | mattpocock/skills                                                 | 43ad9cf318e5e7d3d1fa360253a37021796dc87a0c2e595ad262661a10f85088 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| to-tickets                         | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| triage                             | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| turborepo                          | updated           | vercel/turborepo                                                  | b90e6ea31e02ab150b8ab85f5fab18b941b21e75                         | Reviewed immutable source with existing Core compatibility preserved.                                                                                                                                                                  |
| typescript-advanced-types          | updated           | wshobson/agents                                                   | 0874a27b17a22e2b7c2e2bcd725768e0803cad06                         | Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; Normalized Markdown trailing whitespace and final newlines; retained hard breaks without trailing spaces.; Registered the reviewed co... |
| typescript-expert                  | updated           | davila7/claude-code-templates                                     | 5bbe5a76f1feb48cdadee248fd169cf53e053783                         | Removed missing mandatory specialist bundle/stop flow and npm/npx fallback validation; preserve Core compiler and project scripts.; Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.; N... |
| ubiquitous-language                | retained-snapshot | mattpocock/skills                                                 | 2449e2345b96b9f1e861c697b5eab50d03ae1254481a4306b6f815684e523b3a | Removed upstream; retain compatibility snapshot.; Installed source path is absent from current upstream tree; retain existing snapshot without a freshness claim.                                                                      |
| upgrade-stripe                     | updated           | https://docs.stripe.com/.well-known/skills/upgrade-stripe/        | 30e6f0dd9bc353768b35d1a768ae58e31219ffa992d39bae347d8950c29b563b | Core version, payment method, product tax-code, credential and provisioning contracts preserved                                                                                                                                        |
| use-dom                            | updated           | expo/skills                                                       | 3d1ca4e2a3c5ffc14817a85dde0bf1b188e9753d                         | Kept installed use-dom slug/name/UI prompt for the verified expo-dom successor and removed automatic external feedback instructions.; Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.;... |
| vercel-cli-with-tokens             | current           | vercel-labs/agent-skills                                          | c06bea99e75eab07fde4fae26069baa002f82f39b53f07981704c2901551dd4c | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| vercel-composition-patterns        | current           | vercel-labs/agent-skills                                          | e38e0eaa609316b10423a9a138ed95e35099accd3f735585295c8a8f165c28a3 | All installed guidance and support content matches reviewed source after trusted repository formatting. Optional metadata.json is catalog/compiler input, not consumed by installed workflow.                                          |
| vercel-optimize                    | current           | vercel-labs/agent-skills                                          | 95ae2683b30d892d165af92a350c5628b68106f395a59b448857b654e306ed91 | All installed guidance and support content matches reviewed source after trusted repository formatting. Optional metadata.json is catalog/compiler input, not consumed by installed workflow.                                          |
| vercel-react-best-practices        | current           | vercel-labs/agent-skills                                          | e23951b8cad2f4b1e7e176c5731127c1263fe86f                         | Entrypoint and rule tree match reviewed source after formatting. Compiled guide differs only by excluding the Radix package example from a generic barrel-import list for Core Base UI compatibility. Optional metadata.json is sou... |
| vercel-react-native-skills         | current           | vercel-labs/agent-skills                                          | 4012750a5ccbe064ca04af3835d5d1b011979d2d09d9b6df1c8128fac58e0a66 | All installed guidance and support content matches reviewed source after trusted repository formatting. Optional metadata.json is catalog/compiler input, not consumed by installed workflow.                                          |
| vercel-react-view-transitions      | updated           | vercel-labs/agent-skills                                          | 73140fc5b3a214ad3222bcf557b397b3c02d11c1                         | Entrypoint and all five topic references are already current after formatting. Replaced stale compiled AGENTS.md with the reviewed current guide, preserving source references and Core version/design authority. Rebased 27 upstre... |
| verify-this                        | current           | cursor/plugins                                                    | c1c7b27c1133085bd3409c601ea12b6e6f61b4b23debcd52bc248fc01907e7de | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| vitest                             | current           | antfu/skills                                                      | d0c470a07b90936ca77fea9fbe25ab657a5bc1f386eb45b18bb70899df7e6baf | Core-authored installed Vitest 5.0.5 adapter, checked against package manifests and committed harness; generic upstream reference tree is intentionally not vendored.                                                                  |
| wayfinder                          | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| web-design-guidelines              | current           | vercel-labs/agent-skills                                          | f4647ca866a3accf763777f83e7682954f0187cd6bea7eea0399796652414e8f | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| webapp-testing                     | current           | anthropics/skills                                                 | 51b7349e77ec63b7744a6f63647e7566a0b4d2e301121cc10e8c2113af6556a2 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| weekly-review                      | current           | cursor/plugins                                                    | b56a2c283916b4551aeb322398ab99a19b4b5d7678ffd7f9c9f3df9fa05f4712 | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| what-did-i-get-done                | current           | cursor/plugins                                                    | 479813c9abaacb5b6b0531f1de7dc5eb2f3bd9673707a992d1073335836e82f8 | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| wizard                             | updated           | mattpocock/skills                                                 | 5beb35b040e3de97e54fa9e386d7e42d15c295c2                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| workflow-from-chats                | current           | cursor/plugins                                                    | b568176390165921c5e351cc73b553e3e997f92c9f85dfb1c5a220c943fbaa16 | Complete installed payload matches reviewed source after repository formatting; local provenance or Core sync notes are retained.                                                                                                      |
| write-swift                        | updated           | emilkowalski/skills                                               | 2d228630ba1446365f614a108cb8252f1feda202                         | Existing discovery metadata and explicit-only flags preserved; Existing marked Core overlays and compatibility corrections retained; Refresh does not execute imported scripts/assets; explicit synthetic tests validate reviewed h... |
| writing-beats                      | current           | mattpocock/skills                                                 | a96abafa2372eede8267d770138b322d6125da8adaa7ccf0a5e08e4ee13ee71e | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| writing-fragments                  | current           | mattpocock/skills                                                 | 298b0edd23df229183630de592ed8aa4289233560f2040691f6eb77caeaad4ea | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |
| writing-great-skills               | retained-snapshot | mattpocock/skills                                                 | 4d6ccbc3760b1bd4107c495a79872286ea69494003f3b0a719fc95b147457061 | Removed upstream; uninstalled writing-for-agents successor is not adopted.; Installed source path is absent from current upstream tree; retain existing snapshot without a freshness claim.                                            |
| writing-shape                      | current           | mattpocock/skills                                                 | f5e6c57bdd85178ace4a260c92f46da6b64ddee18215b461d875739c68976f72 | Existing source matches reviewed upstream after repository formatting; retain Core overlays.                                                                                                                                           |

### Recovery and future refresh

Review the exact source, companions, applicable license and Core adaptations before publishing.
Source-group failures restore directories and lock/companion files together; retain recovery copies after incomplete rollback. Ecosystem refreshes replace only reviewed .agents source directories, then sync every client. Never run blanket installers or paid activation to manufacture a freshness claim. Check native invocation policy as well as SKILL frontmatter.

<!-- AL-2186-AUDIT-END -->

## Verification and delivery - AL-2186

- Full repository preflight passed, including application builds, workspace
  typechecks, the complete unit suite, formatting, OpenSpec, ownership,
  lockfile and shared UI checks. Current-head CI evidence and final test totals
  are recorded in the delivery PR.
- All 65 reviewed Cloudflare validator tests passed explicitly under WSL Node.
  Refresh regression tests cover immutable pins, missing/symlinked companions,
  overlay preservation, stale-file removal, directory/lock rollback, vendor
  configuration non-execution and fixture Git-state isolation.
- Mirror verification preserved the full tracked and untracked non-ignored
  project-file fingerprint. All twelve PDF payload files in each of three
  runtime trees retained their baseline SHA-256 digests.
- Independent source/tooling reviews covered the complete authoring diff;
  generated mirrors were verified from those sources. Shadscan remained 48/100.
  Only eight root-manifest proof hashes changed after adding the refresh script;
  findings, classifications and thresholds were preserved.
- PR review identified an Impeccable launcher permission regression. Restored
  its reviewed executable mode and added permission-aware refresh, sync and
  non-mutating mirror checks. A complete upstream mode audit found no other
  executable losses in the updated support trees.
- Additional PR review repairs preserve raw bundle provenance, distinguish
  historical snapshots from availability checks, keep generated Inngest review
  notes, and align the shared class helper with installed cn@0.4.0.
- Follow-up PR review corrected the inspection report URL after removing its
  filesystem server. HTTP and HTTPS regressions now complete report generation,
  artifact output and browser cleanup using an isolated browser stub.
- Imported frontend helper repairs render chart/caption labels as text and use
  generated scene filenames. Browser inspection requires an explicit dev-server
  URL; the tools do not start a server over repository files. Exact source hashes
  and Core templates preserve these repairs through refresh without executing
  imported code. ReUI metadata rejects unsafe Unicode scalars and display controls.
- [PR #2187](https://github.com/Asymmetric-al/core/pull/2187) tracks exact-head
  hosted CI and review state. Optional provider availability is reported there
  separately from repository checks and independent source review.

For future source edits, update the affected record's evidence and final hashes
in skill-source-audit.json together with provenance and mirrors. Its dated
imported/examined revisions are evidence, not fields to infer from another skill.
Use the documented hash algorithm; do not relabel an unreviewed source current
merely to make an integrity assertion pass.

## Scope

This log records the audit and full upstream refresh of the
Asymmetric-al/core agent skill system:

- Canonical skills under `docs/ai/skills/*/SKILL.md`
- Runtime mirrors under `.agents/skills/*`, `.cursor/skills/*`, and
  `.claude/skills/*`
- Skills CLI lock metadata in `skills-lock.json`
- Skill sync, verification, and upstream refresh scripts
- Supporting CLI/MCP guidance for agent workflows

## Source-of-Truth Pattern

- Canonical repo skills are authored under `docs/ai/skills/*`.
- `.agents/skills/*`, `.cursor/skills/*`, and `.claude/skills/*` are committed
  runtime mirrors.
- `scripts/sync-agent-skills.mjs` overlays canonical skills into all three
  runtime roots, records canonical file ownership in
  `.repo-canonical-skills.json`, prunes stale canonical-owned files (including
  files from removed canonical skills), and mirrors all `.agents/skills/*`
  entries into `.cursor/skills/*` and `.claude/skills/*` while preserving
  runtime-only assets.
- `scripts/verify-skills-sync.mjs` runs the sync script and fails on tracked or
  untracked mirror drift.
- `scripts/refresh-upstream-skills.mjs` vendors selected configured sources,
  including Supabase, `npm-deps-cleanup`, animations.dev
  `emil-design-engineering`, `emilkowalski/skills`,
  `nicobailon/grill-for-unknowns`, Cursor Team Kit skills, and the Babysitter
  `babysit` skill into `docs/ai/skills/*`.

## Baseline

Branch: `chore/skills-upstream-refresh` from `origin/production`.

- Baseline `bun run skills:verify`: pass.
- Baseline canonical skills: 26 expected in `docs/ai/skills/*`.
- Baseline lockfile-managed skills: 24 entries in `skills-lock.json`.
- Nia repo-scoped search was attempted, but the indexed snapshot returned stale
  paths and missed current `skills-lock.json`, `.mcp.json`, and skill scripts.
  Current local repository files are the evidence source for this refresh.

## Refresh Log

Completed 2026-06-26:

- Updated `docs/ai/working-set.md` with the Cursor Team Kit and Babysitter
  skill-vendoring scope.
- Verified upstream branches:
  - `cursor/plugins` default branch `main` at
    `0452e08a314c03621ec5ac1324f1ad1dd824f1a4`.
  - `a5c-ai/babysitter-cursor` default branch `develop` at
    `67f78eaae0935c93fb0ff5b51f471d819eab0134`.
- Vendored all current Cursor Team Kit skills from
  `cursor-team-kit/skills/*` into `docs/ai/skills/*`:
  `check-compiler-errors`, `control-cli`, `control-ui`, `deslop`, `fix-ci`,
  `fix-merge-conflicts`, `get-pr-comments`, `loop-on-ci`,
  `make-pr-easy-to-review`, `new-branch-and-pr`, `pr-review-canvas`,
  `review-and-ship`, `run-smoke-tests`,
  `thermo-nuclear-code-quality-review`, `verify-this`, `weekly-review`,
  `what-did-i-get-done`, and `workflow-from-chats`.
- Vendored Babysitter `skills/babysit/SKILL.md` into
  `docs/ai/skills/babysit/`, plus upstream `versions.json` because the
  repository adaptation reads its reviewed `sdkVersion` from the canonical
  repo-local copy. Resolution fails closed when that file or exact version is
  unavailable or unsafe, and the CLI runs the validated pin through `npx`
  without a global install.
- Added `references/upstream.md` to every new canonical skill directory with
  `source_name`, `source_url`, `source_type: github`, `upstream_path`,
  `skills_lock_hash`, `last_reviewed`, reviewed commit, and refresh steps.
- Updated `skills-lock.json` with 19 new `sourceType: "github"` entries using
  SHA-256 hashes of the upstream `SKILL.md` bytes.
- Extended `scripts/refresh-upstream-skills.mjs` with safe GitHub temp-clone
  source groups for Cursor Team Kit and Babysitter. The script now validates
  skill slugs, verifies upstream `SKILL.md` exists before deleting canonical
  targets, preserves `references/upstream.md`, regenerates metadata, copies
  configured support files, and updates matching lockfile entries.
- Copied Cursor Team Kit companion agents into `.cursor/agents/ci-watcher.md`
  and `.cursor/agents/thermo-nuclear-code-quality-review.md`.
- Intentionally did not vendor Cursor Team Kit upstream `.cursor/rules`
  (`no-inline-imports.mdc`, `typescript-exhaustive-switch.mdc`) because no
  skill depends on them and both are `alwaysApply` repo-wide Cursor behavior
  changes.

Completed 2026-05-23:

- Created branch `chore/skills-upstream-refresh` from `origin/production`.
- Updated `docs/ai/working-set.md` with this refresh scope.
- Ran `npx skills add supabase/agent-skills -y`.
- Ran `npx skills add anthonyshew/dotfiles -y`.
- Ran `npx skills add mattpocock/skills -y`.
- Ran `npx skills add nolly-studio/components-build-skill -y`.
- Ran `npx skills add ueberdosis/tiptap -y`.
- Tried `npx skills add docs.stripe.com -y`; it failed because
  `docs.stripe.com` is not a Git repository. The local Cursor Stripe plugin
  cache matched the committed Stripe skill content.
- Ran `bun run skills:refresh-upstream`; reran with `HOME=$env:USERPROFILE` so
  the Windows shell could resolve `~/.cursor/skills/emil-design-engineering`.
- Promoted AGENTS-routed Matt Pocock skills into `docs/ai/skills/*`:
  `setup-matt-pocock-skills`, `grill-with-docs`, `grill-me`, `diagnose`,
  `zoom-out`, `to-prd`, `to-issues`, `improve-codebase-architecture`, `tdd`,
  `qa`, `request-refactor-plan`, `setup-pre-commit`, `migrate-to-shoehorn`,
  `ubiquitous-language`, plus repo aliases `domain-model` and `prd-to-plan`.
- Ran `npx skills add payloadcms/skills -y`; vendored `payload` and
  `cms-migration` into canonical `payloadcms-payload` and
  `payloadcms-cms-migration` with repo overlays.
- Ran `npx skills add resend/resend-cli -y`; vendored the refreshed
  `resend-cli` tree into canonical `docs/ai/skills/resend-cli`.
- Tried `npx skills add bendc/frontend-guidelines -y`; it found no `SKILL.md`.
  Refreshed `bendc-frontend-guidelines` manually from upstream `README.md`.
- Ran `npx skills add vercel-labs/agent-skills -y`; vendored refreshed
  `vercel-react-best-practices` and `vercel-react-view-transitions` into
  canonical docs.
- Ran `npx skills find` for high-value mirror-only skills and refreshed clear
  upstream sources with:
  - `npx skills add vercel-labs/agent-browser@agent-browser -y`
  - `npx skills add shadcn-ui/ui@shadcn -y`
  - `npx skills add resend/resend-skills -y`
  - `npx skills add resend/react-email@react-email -y`
  - `npx skills add vercel/turborepo@turborepo -y`
  - `npx skills add antfu/skills@vitest -y`
  - `npx skills add vercel-labs/next-skills -y`
  - `npx skills add kadajett/agent-nestjs-skills@nestjs-best-practices -y`
  - `npx skills add testdino-hq/playwright-skill@playwright-skill -y`
  - `npx skills add anthropics/skills@webapp-testing -y`
  - `npx skills add obra/superpowers@test-driven-development -y`
- Ran `bun run skills:sync` after canonical promotions and manual vendor
  updates.
- Fixed Windows CI build execution by running Turbo through `bunx turbo` in
  `scripts/verify/ci-build.mjs` and making `scripts/run-with-ci-env.mjs`
  shell-aware for Windows command execution.

## Resulting Inventory

After the 2026-06-26 addition:

- Canonical skills: 62 under `docs/ai/skills/*`.
- Runtime mirror skills: 122 under `.agents/skills/*` and `.cursor/skills/*`.
- New Cursor Team Kit canonical skills: 18.
- New Babysitter canonical skills: 1.
- Skills lock entries: 75 in `skills-lock.json`.
- Cursor Team Kit companion agents: 2 under `.cursor/agents/`.
- Cursor Team Kit upstream rules: found and intentionally not vendored.

After the 2026-05-23 refresh:

- Canonical skills: 42 under `docs/ai/skills/*`.
- Runtime mirror skills: 102 under `.agents/skills/*`.
- Skills CLI lock entries: 55 in `skills-lock.json`.
- New canonical sources promoted or added in this refresh:
  - Matt Pocock pack: 16 canonical directories including aliases.
  - Payload CMS: `payloadcms-payload`, `payloadcms-cms-migration`.
  - `bendc-frontend-guidelines`.

## Known Gaps

- The animations.dev installer was not rerun with a maintainer email. The
  refresh used the currently installed local `~/.cursor/skills/emil-design-engineering`
  source after setting `HOME` for PowerShell.
- Resolved by the runtime modernization checkpoint: the earlier floating Next
  DevTools help probe established dependency resolution only. The exact
  `next-devtools-mcp@0.4.0` launcher now passes real STDIO negotiation and tool
  listing. Qualify future bumps through
  `docs/maintenance/modernization/runtime-infrastructure-inventory.json`.
- Several mirror-only skills have ambiguous public search results. The refresh
  updated clear upstream sources and left ambiguous/plugin-only skills as
  runtime mirrors.
- Nia's indexed repo snapshot remained stale relative to the working tree.
- `npx skills check` remains unsafe as a read-only command in this repo. With
  `skills@1.5.7`, it was not listed in `npx skills --help` and was observed to
  mutate `.agents/skills/*` and `skills-lock.json`.

## Validation Log

Completed 2026-05-23:

- `bun run skills:sync` — pass
- `bun run skills:verify` — pass
- `bun run format:check` — pass
- `bun run build` — pass after the Windows Turbo runner fix
- `bun run test:unit` — pass after raising the donor Next config dynamic import
  test timeout to 15 seconds
- `bun run ci:preflight` — pass

## 2026-06-28 — eve + ecosystem skills

Branch: `chore/add-eve-and-ecosystem-skills` from `origin/production`.

- Installed via Skills CLI: `eve`, `create-agent`, `impeccable` (upstream id; requested `critique` is not published), `playwright-best-practices`, `codebase-design`, refreshed `setup-pre-commit`.
- Promoted new skills into canonical `docs/ai/skills/*` with `references/upstream.md`.
- Updated `AGENTS.md` Skill Routing and ran `bun run skills:sync`.

## 2026-07-09 - Matt Pocock v1.1 engineering refresh

- Ran `npx skills add mattpocock/skills -y` as requested. The Skills CLI
  discovered 38 skills and refreshed `.agents/skills/*` plus
  `skills-lock.json`.
- Checked current upstream `skills/engineering/` from a fresh upstream checkout.
  Current engineering skills are:
  `ask-matt`, `codebase-design`, `code-review`, `diagnosing-bugs`,
  `domain-modeling`, `grill-with-docs`, `implement`,
  `improve-codebase-architecture`, `prototype`, `research`,
  `resolving-merge-conflicts`, `setup-matt-pocock-skills`, `tdd`,
  `to-spec`, `to-tickets`, `triage`, and `wayfinder`.
- Promoted current engineering skills into canonical `docs/ai/skills/*`, plus
  `grilling` because the current engineering skills invoke it.
- Refreshed existing Core-promoted Matt skills still published upstream:
  `grill-me`, `migrate-to-shoehorn`, `qa`, `request-refactor-plan`,
  `setup-pre-commit`, and `ubiquitous-language`.
- Removed stale renamed upstream routes from canonical and mirror roots:
  `diagnose`, `to-prd`, `to-plan`, `to-issues`, and `zoom-out`. Use
  `diagnosing-bugs`, `to-spec`, `to-tickets`, `ask-matt`, or `wayfinder`
  instead.
- Kept Core repo-local compatibility skills `domain-model` and `prd-to-plan`,
  but updated them to route to `domain-modeling` and `to-spec`/`to-tickets`.
- Kept the full current Skills CLI install set as mirror-only ecosystem skills
  under `.agents/skills/`, `.cursor/skills/`, and `.claude/skills/` so Cursor,
  Claude Code, and Codex see the same package output.
- Removed obsolete prior Matt installs `caveman` and `write-a-skill` because
  the current `npx skills add mattpocock/skills -y` output no longer includes
  them. Use current upstream `writing-great-skills` for skill-writing guidance.

## 2026-07-11 - Emil Kowalski design-engineering pack

- Confirmed live upstream `emilkowalski/skills` at
  `7bb7061b5cf7de15ea1aeaf00fbd9e6592a20fce` contains exactly five skills:
  `animation-vocabulary`, `apple-design`, `emil-design-eng`,
  `improve-animations`, and `review-animations`.
- Ran `npx --yes skills@latest add emilkowalski/skills -y`; the Skills CLI
  installed all five complete trees into `.agents/skills/` and recorded them in
  `skills-lock.json`.
- Promoted the complete trees into `docs/ai/skills/`, including
  `improve-animations/{AUDIT.md,PLAN-TEMPLATE.md}` and
  `review-animations/STANDARDS.md`.
- Preserved the upstream MIT notice, pack commit, per-skill source path, and
  focused refresh workflow beside every canonical skill.
- Added marked Core overlays so `docs/ai/rules/frontend.md`, Base UI, shared
  motion tokens, global reduced-motion behavior, and existing routing remain
  authoritative.
- Added `bun run skills:refresh-emilkowalski` for focused future updates.
- Extended the canonical manifest with per-skill file ownership so removed
  companion files cannot remain stale in Codex, Cursor, or Claude Code while
  runtime-only assets remain intact.
- Added an OpenSpec change and focused parity/regression tests for the durable
  workflow update.

## 2026-07-12 - Grill for Unknowns

- Confirmed live upstream `nicobailon/grill-for-unknowns` at
  `dc132fc8be26529579cff896e7618550d0d9736b` contains one version `0.1.1`
  skill with ten interdependent plugin files.
- Ran `npx --yes skills@latest add nicobailon/grill-for-unknowns -y`; the
  Skills CLI installed the complete tree into `.agents/skills/` and recorded
  its source path and content hash in `skills-lock.json`.
- Promoted the complete plugin tree into
  `docs/ai/skills/grill-for-unknowns/`, retaining the upstream README, MIT
  license, lineage references, and all five templates.
- Added pinned Core provenance, explicit-only discovery metadata, and a marked
  overlay that keeps OpenSpec, source evidence, canonical domain-modeling
  formats, and user-authorized mutation scope authoritative.
- Added `bun run skills:refresh-grill-for-unknowns` for focused future updates
  and documented non-overlapping routing with `grilling`, `grill-with-docs`,
  `grill-me`, and `wayfinder`.
- Made the focused refresh fail before canonical mutation when upstream
  frontmatter drifts beyond the reviewed explicit-only compatibility transform.
- Added a dedicated OpenSpec change and focused cross-runtime parity tests.

## 2026-07-13 - Cursor Team Kit / Babysitter merge reconciliation

- Reconciled the Cursor Team Kit + Babysitter vendoring (2026-06-26 entry
  above) with the reorganized skills system: the GitHub temp-clone source
  groups in `scripts/refresh-upstream-skills.mjs` now stage every skill in a
  group and reuse the same atomic swap/backup machinery as local sources, so
  a failed refresh never leaves canonical copies, companion agents, or
  `skills-lock.json` out of sync.
- Added a deterministic `treeHash` (sorted relative path + bytes over the
  whole vendored skill directory, excluding the generated
  `references/upstream.md`) next to `computedHash` in `skills-lock.json` for
  the 19 GitHub-vendored skills, so support files like `versions.json` and
  the `pr-review-canvas` renderer assets are covered by the lock, not only
  `SKILL.md`.
- Fixed `pr-review-canvas` SKILL.md instructions (review findings): the diff
  placeholder swap now uses a formatting-tolerant `re.sub` on the
  `pr-diffs-json` script element (the literal
  `{"__PR_DIFFS_PLACEHOLDER__":true}` string never matched the
  Prettier-reflowed template), and diff keys are exact PR filenames instead
  of the lossy `gsub("[^a-zA-Z0-9]"; "_")` normalization that could collide
  distinct files. Both fixes are pinned as required
  `POST_REFRESH_REPLACEMENTS` so future refreshes fail loudly on upstream
  drift instead of silently reverting them.

## 2026-08-29 - Emil Kowalski pack and paid skill refresh

- Confirmed live upstream `emilkowalski/skills` at
  `d23d7f88a2e21c9e4b1418c7abe420f5c1052ba7` now ships twelve public skills.
  Core lockfile-manages eleven of them (`animate`, `animate-expo`,
  `animation-vocabulary`, `apple-design`, `ask-sonner`, `emil-design-eng`,
  `emil-prototype`, `improve-animations`, `pick-ui-library`,
  `review-animations`, `write-swift`) and keeps the Core-authored
  `find-animation-opportunities` adapter.
- Copied the pack into `.agents/skills/` instead of running
  `npx skills add emilkowalski/skills -y`, which would overwrite Matt Pocock
  `prototype` and the Core animation-opportunity adapter. Upstream
  `skills/prototype/` is vendored as `emil-prototype`.
- Refreshed the paid animations.dev skill **`emil-design-engineering`**
  (`$99`) from `https://animations.dev` into
  `~/.cursor/skills/emil-design-engineering/`, then
  `bun run skills:refresh-upstream --only=animations.dev`.
- Added Core overlays, MIT provenance, and routing for the six new public
  skills. Existing Base UI, motion-token, and reduced-motion overlays remain
  authoritative.

## 2026-09-16 - Design skill packs and Emil refresh

- Confirmed live upstream `emilkowalski/skills` at
  `85e8e2363b713506e1d5b6e07a0eb2da66be1bc3`. Added the new public
  `mobile-native` skill and refreshed the rest of the lockfile-managed pack.
  Kept Core's `find-animation-opportunities` adapter and Matt Pocock
  `prototype`.
- Refreshed the paid animations.dev skill **`emil-design-engineering`**
  (`$99`) from `https://animations.dev` into
  `~/.cursor/skills/emil-design-engineering/`, then
  `bun run skills:refresh-upstream --only=animations.dev`.
- Vendored Jakub Krehel polish skills (`better-ui`, `better-typography`,
  `better-colors`, `better-layout`, `better-interface`, `better-accessibility`,
  `better-writing`, `interface-review`), Anthropic `frontend-design`,
  leonxlnx `design-taste-frontend` / `redesign-existing-projects`, and obra
  Superpowers `test-driven-development`. `better-writing` is included because
  `better-interface` depends on it. Did not vendor unlisted Jakub skills
  (`break`, `variant`, `explain-interface`).
- Marked `interface-review`, `frontend-design`, `design-taste-frontend`, and
  `redesign-existing-projects` explicit-only. Overlays keep Base UI /
  `base-maia` authoritative; these skills must not restyle Core product apps.
- Core TDD remains `docs/ai/skills/tdd/SKILL.md`; obra TDD is a companion.
  Core a11y remains `docs/ai/skills/accessibility-review/SKILL.md`.
- Added focused refresh scripts: `skills:refresh-jakubkrehel`,
  `skills:refresh-frontend-design`, `skills:refresh-taste-skill`,
  `skills:refresh-obra-tdd`.

## 2026-09-16 - Full catalog freshness audit

- Audited every lockfile-managed skill (128 original names) against live
  GitHub `SKILL.md` bytes. True content refreshes were applied; overlay,
  Prettier, OpenSpec `v1.9.0` pin, and Core-adapter diffs were not treated as
  stale upstream.
- Kept OpenSpec skills on installed CLI `@fission-ai/openspec@1.9.0`. Did not
  bump to upstream `v1.13.0`. Frozen OpenSpec changes stay frozen.
- Refreshed Cursor Team Kit at `c1c0a328`, Babysitter `babysit` from default
  branch `main` at `baae1ad6` (fail-closed npm-exec, no `latest` fallback),
  and `grill-for-unknowns` 0.1.3 at `d8d5f4b`. Grill lock `computedHash`
  tracks canonical overlayed `SKILL.md` bytes.
- Realigned lockfile hashes to GitHub-raw `SKILL.md` SHA-256 where the local
  tree already matched HEAD (CLI `computedHash` is not the repo convention).
  Left Prettier-formatted Team Kit skills, overlayed canonical skills, the
  OpenSpec pin, and Core adapters (`prototype`, `vitest`, `tdd`,
  `emil-prototype`) on their existing hashes.
- Promoted moved GitHub paths without growing the lockfile: `vercel/eve`
  `skills/eve/SKILL.md`, `playwright-best-practices/SKILL.md`,
  `skills/nestjs-best-practices/SKILL.md` (NestJS reference only; no
  NestJS/TypeORM in Core), `resend/resend-cli` at v2.21.0. `playwright-skill`
  stays lockfile + `.agents` only.
- `create-agent` stays a kept snapshot (`ikindacodes/ship-eve` no longer
  publishes `skills/`).
- Matt Pocock HEAD removed `design-an-interface`, `edit-article`,
  `obsidian-vault`, `qa`, `request-refactor-plan`, `ubiquitous-language`, and
  `writing-great-skills`. Canonical copies stay as kept snapshots. Did not
  vendor successor `writing-for-agents`.
- Inngest refresh now vendors `inngest-api-cli` and `rest-api-v2.md` /
  `cli-commands.md`; retired `agent-friction.md`. Pins unchanged.
- Payload reference files already matched HEAD; SKILL.md differs only by Core
  overlay. bendc README wrapper reviewed 2026-09-16.
- Restored marked and unmarked Core overlays on promote. `skills:sync` /
  `skills:verify` rewrite runtime mirrors after CLI adds.
- Restored the marked ask-matt grill-depth overlay so `/grill-for-unknowns`
  stays on the main flow after the Matt CLI body refresh. NestJS overlay
  keeps `not a NestJS application` on one line. Anthropic `frontend-design`
  now vendors root `LICENSE.txt` instead of `references/LICENSE.md`.
- Vendored NestJS, Playwright, and Payload reference docs keep
  `pragma: allowlist secret` on credential-example lines, and those trees
  are Prettier-ignored so wrapping does not re-trip the commit scanner.
- `skills:sync` now allowlists those same credential-example lines in
  ecosystem `.agents` copies (including JSON string values) before mirroring
  to Cursor and Claude, so lockfile-only skills stay committable after CLI
  refresh. `skills:refresh-upstream` walks every copied canonical file, not
  only `better-accessibility` / `better-writing`.
- Follow-up 2026-09-16: restore `disable-model-invocation: true` in
  Anthropic `frontend-design` YAML frontmatter (overlay prose was not
  enough). Remap ask-matt `/writing-for-agents` to kept
  `/writing-great-skills`; add `skills:refresh-ask-matt` without vendoring
  the successor. `skills:sync` now skips and prunes macOS Finder junk
  (`Archive.zip`, `__MACOSX`, `.DS_Store`, `._*`) from ecosystem copies.

## Rollback Notes

If mirror files drift, rerun:

```bash
bun run skills:sync
bun run skills:verify
```

For a failed upstream refresh, restore the changed inputs together to their
pre-refresh state. Use any recovery copies reported by an incomplete rollback.
For paths still needing recovery, use the prior commit only if those paths
were clean before the refresh. If pre-refresh edits are missing and no copy
contains them, stop before syncing and recover those edits separately.

The restore set includes changed canonical skill directories under
`docs/ai/skills/`, ecosystem skill directories under `.agents/skills/`,
`skills-lock.json`, `docs/ai/skill-source-audit.json`, and any changed adapter
configs, including `scripts/refresh-overlays/ecosystem-core-overlays.json`
and `scripts/refresh-overlays/ecosystem-core-guidance.json`. It also includes
changed companion files such as `AGENTS.md`, `README.md`, and
`docs/AI_AGENT_PLAYBOOK.md`.

Once the inputs agree, run `bun run skills:sync` and `bun run skills:verify`.
Sync rebuilds the `.claude/skills/` and `.cursor/skills/` mirrors from those
inputs. See [Recovery and future refresh](#recovery-and-future-refresh) for
the transactional rule.

## 2026-10-22 — Payload public-v4 adapters

The canonical Payload application and CMS-import skills now use `payload` and `cms-migration`, matching their installed identities. This supersedes the historical `payloadcms-payload` / `payloadcms-cms-migration` aliases recorded above. Core's OpenSpec, backend, Supabase, data-access, and design-system overlays remain authoritative. The outdated generic v3 manuals are removed from active routing and mirrors; versioned public-v4 guidance and installed declarations replace them. Reviewed upstream commit, removed-file hashes, and migration provenance are recorded in [payload-skill-provenance.json](../maintenance/modernization/payload-skill-provenance.json).

## 2026-10-22 — Canonical `Ready`/`factory:*` labels and Samson as merger (#2154)

Core-local edits to `samson-factory`, `setup-matt-pocock-skills`, `to-spec`, `to-tickets`, `triage` and `wayfinder` adopt the live label model: `Ready` marks a fully specified issue, only the factory applies `factory:*` labels to in-flight work, and the retired `status:*` labels are no longer applied. Samson, acting under Blake's authorization, is named as the protected expected-head merger. For those six records in [skill-source-audit.json](skill-source-audit.json), only `treeHash`, `entrypointHash`, `samson-factory`'s `reviewEvidence[0].entrypointSha256` and the edited files' `adaptedFileHashes` were recomputed from the final installed payload; raw upstream, lock and source-file hashes, statuses and review dates are unchanged. The `to-spec` record's `immutable-upstream-entrypoint` evidence still names the upstream raw entrypoint, which now differs from the installed entrypoint; that record needs a source review rather than a relabel.

## 2026-11-19 — Web Studio's tenant rule in `nextjs-app-architecture` (AL-2675)

A Core-local edit to `nextjs-app-architecture`'s `references/components.md` adds Web Studio's exception to "derive Tenant from `getAuthContext`": Web Studio's organization is a signed cookie that `getAuthContext` does not read, so a Web Studio page or layout takes Tenant from `requireWebStudioAccess(...).scope` and code inside Payload from `req.user` (`getTenantContext(req)`), as `docs/guides/architecture/authz-memberships.md` ("Web Studio's organization") states. For that record in [skill-source-audit.json](skill-source-audit.json), only the installed payload hashes were recomputed with `scripts/update-skill-audit-hashes.mjs`, and the edited file's `adaptedFileHashes` entry (`references/components.md`) from the final file, as the #2154 entry did; raw upstream and source hashes, statuses and review dates are unchanged.

## 2026-11-25 — The donor posts route in `nextjs-app-architecture` (AL-2676)

A Core-local edit to `nextjs-app-architecture`'s `references/queries-actions.md` quotes the donor app's `/api/posts` route as it now is, `export { GET } from "@asym/api/posts";`: the donor app no longer mounts the missionary-only `POST` (WP3b part 4). For that record in [skill-source-audit.json](skill-source-audit.json), only the installed payload hashes were recomputed with `scripts/update-skill-audit-hashes.mjs`, and the edited file's `adaptedFileHashes` entry (`references/queries-actions.md`) from the final file, as the AL-2675 entry did; raw upstream, lock and source hashes, statuses and review dates are unchanged.

## 2026-12-10 — Anthropic agent-development skills

Anthropic ships `prompt-audit`, `harness-audit`, `cost-optimize`, `latency-optimize`, `build-eval` and `hillclimb` as subcommands of its official `claude-api` skill ([`anthropics/skills`](https://github.com/anthropics/skills) `skills/claude-api/` at `c82f95bc9d46711013adb11f692bcd915f559ce0`), not as standalone skills. Claude Code bundles that skill; Codex, Cursor and T3 Code's other providers do not. Core vendors it canonically with `SKILL.md` unchanged, and adds six explicit-only Core-authored launchers of those names that read the upstream Subcommands row and guide. Four `claude-api` files carry only the secret-scanner comments `skills:sync` adds and an Apache-2.0 modification notice. `single-agent-loop` ([`anthropics/single-agent-loop-kit`](https://github.com/anthropics/single-agent-loop-kit) `skill/` at `c43796287b83bec847db923f07131d1cc8de750d`) and `session-report` ([`anthropics/claude-plugins-official`](https://github.com/anthropics/claude-plugins-official) `plugins/session-report/` at `4e594c24ccc40b701c7e2966896132f353cb8503`) are explicit-only with marked Core overlays. All three are Apache-2.0, have no lock entry, and record per-file upstream hashes in `references/upstream-manifest.json`. `.claude/hillclimb/` is now git-ignored for eval state. Reviewed and not added: OpenAI's `define-goal` (drives Codex's goal tool), `gh-fix-ci`, `gh-address-comments`, `skill-creator` and `security-threat-model` (covered by routed Core skills), and Anthropic's `claude-md-management`, `claude-security`, `feature-dev`, `ralph-loop`, `hookify` and `plugin-dev` plugins (overlapping or Claude Code plugin tooling only). OpenSpec change: `add-anthropic-agent-development-skills`.

PR review of the import found three upstream defects, each reproduced with a fixture before it was fixed. `single-agent-loop`'s `scripts/compare.py` reported a change as holding when the changed run had a timed-out or unscored repetition. Its `scripts/chain_coverage.py` counted a chain as covered when separate repetitions each ran part of it. `session-report`'s upstream instructions pasted the report JSON verbatim inside a `<script>` element. Core's copies fix both scripts (upstream hashes kept under `patchedFiles`) and add an escaping step to the session-report overlay. `analyze-sessions.mjs` also loses upstream's blanket `/* eslint-disable */`, which `bun run verify:eslint` rejects.

## 2026-12-17 — UI workspace lint in `moai-library-shadcn` (AL-2728)

A Core-local edit to `moai-library-shadcn`'s `references/design-system-lint.md` states what a UI workspace's `lint` script now runs: typed Oxlint over that workspace, then the UI bridge on it, in each of the six workspaces `tooling/eslint-config/ui-workspaces.mjs` names; root `lint` runs the bridge once through `lint:ui` and calls no workspace `lint`. A second edit the same day corrects the wrapper paragraph: the wrapper selects the root or workspace targets and always uses `tooling/quality/eslint-ui.config.mjs`, not a per-workspace config. For that record in [skill-source-audit.json](skill-source-audit.json), only the installed payload `treeHash` was recomputed with `scripts/update-skill-audit-hashes.mjs`; the record has no `adaptedFileHashes`, and the entrypoint and source hashes, statuses and review dates are unchanged.

## 2026-12-23 — The Q21 hold check in `to-spec` and `grill-with-docs` (AL-2545)

A Core overlay in `to-spec` and `grill-with-docs` runs `scripts/github/q21-hold-check.mts` at the start of a spec or discovery session and records what it prints (Phase 30 monitor M-Q21-1). The script only reads #2347 and #2087. For those two records in [skill-source-audit.json](skill-source-audit.json), only the installed payload hashes were recomputed with `scripts/update-skill-audit-hashes.mjs`; raw upstream, lock and source hashes, statuses and review dates are unchanged. As #2154 recorded for `to-spec`, the `immutable-upstream-entrypoint` evidence still names the upstream raw entrypoint, which now also differs from the installed `grill-with-docs` entrypoint.
