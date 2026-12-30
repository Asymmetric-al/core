<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Core repository instructions

This is the always-on coding-agent entrypoint for `Asymmetric-al/core` (Codex reads it directly; Claude Code loads it through `CLAUDE.md`). Keep it a compact constitution and router. Detailed procedures belong in the nearest nested `AGENTS.md`, a canonical rulebook, a discovered skill, configuration, or ordinary documentation.

## Start every task

1. Identify the app, package, or operational area in scope.
2. Read the nearest applicable `AGENTS.md` before editing that subtree.
3. Inspect current source, tests, manifests, and configuration relevant to the requested change before choosing a workflow.
4. For non-trivial behavior, workflow, or durable-convention changes, read `openspec/project.md`, the relevant `openspec/specs/**`, and matching active changes under `openspec/changes/**`.
5. Before every authored JavaScript or TypeScript edit, including shell writes, follow `docs/ai/rules/code-quality.md` and its Core Ultracite skill. If edit feedback is missing or incomplete, use the explicit checks there and report what they covered.
6. Load explicitly requested skills, the skills the scoped instructions and rulebooks name for the task, and any discovered skill that clearly matches. Respect explicit-only invocation settings. Read supporting references only as needed; skills do not replace repository context.
7. Preserve user-owned changes and keep the diff focused on the requested outcome. Use the [OpenSpec decision guide](openspec/project.md#decision-guide) to place fixes and features in the roadmap and handle bugs or possible improvements discovered during implementation.

## Repository map

Core is Asymmetric.al: one connected platform for Christian missions sending organizations. Organizations are tenants; staff, missionaries and donors are users within them. Accepted intent lives in `openspec/specs/platform-product-intent/spec.md` and `openspec/specs/platform-surfaces/spec.md`.

It is a Bun + Turborepo monorepo with three Next.js App Router applications carrying four product surfaces:

- `apps/admin` (`@asym/admin`) — Mission Control: staff operations and the home of operational depth
- `apps/donor` (`@asym/donor`) — the donor portal (authenticated self-service, `apps/donor/app/(dashboard)`) and the public ministry website (discovery, stories and public giving, `apps/donor/app/(public)`)
- `apps/missionary` (`@asym/missionary-app`) — the missionary workspace for support raising and communication

Apps own surface-specific routes and UI. Shared behavior belongs in workspace packages such as `packages/api`, `packages/auth`, `packages/database`, `packages/env`, and `packages/ui`. Each fact has one owner; surfaces show role-appropriate projections of it, so trace a shared record's consumers across apps before changing it.

`docs/guides/architecture/overview.md` maps current routes and data flow. Use `package.json`, `turbo.json`, and `docs/ai/monorepo-architecture.md` for the current workspace and command details; do not duplicate volatile package versions here.

## Authority and evidence

When repository sources conflict, use this order:

1. The current user request and applicable safety or approval boundaries.
2. Accepted domain-owner intent and explicit later ratified amendments, reconciled through OpenSpec. Check scope, supersession and merge state; active changes do not prove implementation. Use `docs/ai/document-authority.md` for source and generated-view ownership.
3. This file, then the nearest nested `AGENTS.md` and applicable canonical rulebook.
4. Current source, tests, manifests, lockfiles, installed package documentation, and runtime evidence.
5. Current official external documentation for the installed version.
6. General model knowledge only as a last resort.

For intent conflicts, follow the owning contract and explicit supersession, not file age or directory alone. Current source, tests and runtime establish what exists; ratification or document publication does not establish activation.

Prefer verifiable local evidence over remembered APIs. When runtime state matters and a relevant tool is actually registered and available, inspect it rather than guessing. Optional helpers such as Nia (`docs/ai/nia.md`) and Exa (`docs/ai/exa.md`) are never required for basic repository correctness; use them conditionally alongside local source and installed docs.

Use the tool for the requested machine, service or editor. A local search covers only this checkout and can miss remote files or unsaved edits. For an unfamiliar path, search from a known directory and open the returned path. Check current state and tool limits before acting.

## Scoped instructions

Open the closest file for the path being changed:

| Scope                               | Instruction file                 |
| ----------------------------------- | -------------------------------- |
| Admin app                           | `apps/admin/AGENTS.md`           |
| Donor app                           | `apps/donor/AGENTS.md`           |
| Missionary app                      | `apps/missionary/AGENTS.md`      |
| Server APIs and mutations           | `packages/api/AGENTS.md`         |
| Auth and sessions                   | `packages/auth/AGENTS.md`        |
| Database types and browser data     | `packages/database/AGENTS.md`    |
| Shared UI                           | `packages/ui/AGENTS.md`          |
| Product Eve runtime                 | `packages/eve-runtime/AGENTS.md` |
| Supabase migrations and seed        | `supabase/AGENTS.md`             |
| Operational and maintenance scripts | `scripts/AGENTS.md`              |

Nested files contain only local constraints. They do not replace repository-wide rules.

## Domain routing

Read the rulebooks for the work in scope; a small edit does not require loading unrelated domains.

| Work                                 | Read before editing                                     |
| ------------------------------------ | ------------------------------------------------------- |
| General workflow, branches, PRs, CI  | `docs/ai/rules/general.md`                              |
| Code quality, lint, format, comments | `docs/ai/rules/code-quality.md` and its Ultracite skill |
| Frontend, UI, UX, accessibility      | `docs/ai/rules/frontend.md` and `packages/ui/AGENTS.md` |
| Backend, auth, Supabase, data        | `docs/ai/rules/backend.md`                              |
| API routes or business data access   | `docs/guides/architecture/data-access-boundary.md`      |
| Tests, Playwright, a11y, performance | `docs/ai/rules/testing.md`                              |
| Behavior oracles, executable laws    | `docs/ai/rules/oracles.md`                              |
| OpenSpec changes                     | `docs/ai/rules/openspec.md`                             |
| TypeScript configuration             | `docs/ai/rules/typescript-future-proofing.md`           |
| Skill selection or maintenance       | `docs/ai/rules/agent-skill-routing.md`                  |
| Automated code review                | `docs/ai/rules/review-bots.md`                          |

## Critical Core invariants

- **Product safety:** tenant and permission correctness outrank convenience. Preserve financial and operational truth, keep secrets and privileged effects server-side, and never weaken auth, payment, webhook, or data boundaries for a shortcut. Relevant durable intent lives in `openspec/specs/platform-principles/spec.md` and `openspec/specs/platform-boundaries/spec.md`.
- **CRM retirement:** Asym Postgres owns all CRM truth. Twenty CRM is retired; do not restore its clients, credentials, vendor store, sync, cutover or rollback paths. Dated records and compatibility identifiers do not authorize a live integration.
- **Data ownership:** business database logic belongs in `packages/api`; app API route handlers stay thin. Page code reaches business data only through its own app's API, by the `packages/database` hooks and route-backed collections; no product module makes a browser database client, and Storage by path is the one named exception. Follow the data-access boundary guide and its enforced exceptions.
- **UI system:** every UI or UX change must preserve exact `base-maia`, Zinc-oriented semantic CSS-variable tokens, shared ownership in `packages/ui`, and the existing Core design language. Base UI and UI SDK are both approved for shared components; reuse existing `@asym/ui` components first and prefer Base UI over Radix. Do not introduce another style, preset, competing component system, or app-local fork. `packages/ui/AGENTS.md` holds the details.
- **TDD:** substantive features, bug fixes, and behavior-changing refactors use red-green-refactor at the nearest stable seam. Documentation-only, formatting-only, exact generated mirrors, and provenance-only changes use deterministic structural verification instead of artificial failing tests.
- **Next.js navigation:** all apps use Cache Components and partial prefetching. For route work, inspect the app config and treat each server await as an intentional Stream, Cache, or Block decision. Detailed rules and tests live in the frontend rulebook and matching Next.js skills.
- **Generated and mirrored content:** consult `docs/ai/protected-paths.md` before editing generated, mirrored, or vendored trees. Canonical skill sources live in `docs/ai/skills` and ecosystem-origin skills in `.agents/skills`; use `bun run skills:sync` to write mirrors and `bun run skills:verify` to check them without mutation.

## Next.js and runtime truth

For Next.js work, read the nearest matching `node_modules/next/dist/docs/`. Directory numbering and file extensions vary by version.

For App Router docs, list matches by topic from the repository root with `node scripts/next-guide.mjs <app> <topic>` or use the available Next.js guide finder. When dependencies are absent, use `committed` as the app. Open the returned path.

If the finder is unavailable, list the app's installed guides or search the committed `.next-docs/` tree directly. Do not regenerate or embed a compressed documentation index in this file.

Use live Next.js diagnostics or browser inspection only when the relevant server and tool are available. Tool registration belongs in `.codex/config.toml`; task-specific usage belongs in the matching skill or rulebook, not in this always-on file.

## Skills

Codex discovers repository skills from `.agents/skills` (Claude Code and Cursor use the `.claude/skills` and `.cursor/skills` mirrors) and loads their full instructions only when invoked or matched. Clients cap the skill listing, so many skills appear by name only; a listed name still loads. Do not maintain an individual skill catalog here.

Open the path listed by the client. If only a name is visible, search installed `SKILL.md` files by their frontmatter name. Ecosystem skills can be nested and may have no canonical copy. For authoring or ambiguous routing, use `docs/ai/rules/agent-skill-routing.md`. Edit canonical sources, then run the repository sync and verification commands.

## Commands and verification

Use Bun and the scripts declared in the current root `package.json`.

Reuse a result only when it covers the current revision, working tree and requested scope. Check that a retry covered every earlier failure. Once the required evidence is complete, stop exploring unrelated paths.

If a machine or service is offline, report which check could not run and continue independent checks on available machines. Respect explicit prerequisites. Distinguish an attempted check from one that completed.

- In a fresh checkout or worktree, follow the runtime checks in `README.md` before `bun install --frozen-lockfile`, then run `node scripts/agent-hooks/verify-checkout.mjs`. Verify edit-hook delivery separately.
- Dev: `bun run dev:admin`, `bun run dev:donor`, `bun run dev:missionary`
- Whole-suite code gate (locally only on a machine you do not share): `bun run check`
- Individual gates: `bun run lint`, `bun run typecheck`, `bun run test:unit`, `bun run format:check`
- Workspace contract: `bun run verify:workspace-contract`
- Docs, skills and specs: `bun run skills:verify`, `bun run openspec:validate`, `bun run verify:openspec-deltas`, then `bunx vitest run tests/unit/docs`
- Before a handback or a push: the tests you added or changed, every test file that names a file you changed, the browser spec that drives a screen you changed, the pins, and for a migration the replay and your own real-stack suites. `git push` runs the fast profile (`bun run ci:preflight -- --fast`) itself, so do not run it separately. `docs/ai/rules/general.md` (CI gate) has the rule; `docs/ci.md` has the searches.
- PR readiness: the required checks green on the exact head, read from GitHub. Except into `production` or from a fork, a pull request runs only the fast checks; the merge queue runs the whole suites once, so green checks on the pull request do not prove the tests pass. The full local profile, `bun run ci:preflight`, is what a push to `production` and the Samson workflow's publish step run; it is not a step before a pull request.

Run the smallest relevant checks while iterating, then the local checks above. Do not run a whole suite (`bun run test:unit`, `bun run test:acceptance`, `bun run check`, the full profile) on a machine you share with other agents. These runs can fail under load. The merge queue runs them before every merge. That sizes what you re-run, never whether your change has a test: red before green stays the rule.

Parallel worktrees: port and name variables (`PLAYWRIGHT_*`, `API_CONTRACT_*`, `AUTH_MAIL_*_PORT`, `CORE_DEV_<APP>_PORT`) are per worktree. When several agents test at once, cap workers with `bun run test:unit -- --maxWorkers=N` or `CORE_VITEST_MAX_WORKERS`. `docs/ai/rules/testing.md` (Parallel worktrees) lists them.

Tip: Keep the session or job handle for a local command and continue independent work while it runs. Prefer a completion notification or a bounded wait that returns on exit over sleeping and scanning logs. If neither is available, poll job status with a deadline. A wait can time out while the job still runs. Check the original command’s exit status and output before reporting success.

Avoid repeating passed checks unless new edits, failures, unresolved risk, or required workflow gates justify it. Do not bypass hooks or claim checks that were not run. Secrets stay out of source, docs, commands, and logs.

Complete the requested outcome, including relevant verification and fixes for failures caused by the change, within the authorized scope. Continue routine, reversible local work without asking for approval at each step. Stop at the user's requested review or planning boundary, when further action needs new authorization, or when a genuine blocker requires user input.

## Code review rules

- Report behavior findings only with concrete `file:line` evidence.
- Prioritize data loss, tenant/auth bypass, money/payment/webhook errors, migration hazards, crashes, and real regressions.
- Missing coverage on new money, auth, or data behavior is substantive; formatting and naming are not blockers unless they hide correctness risk.
- On re-review, raise only new blocking or important findings. Do not create fix-then-nit loops.
