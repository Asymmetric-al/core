# General Project Rules — Rules

**Name:** `general-rules`
**Purpose:** Baseline workflow, labeling, CI gates, and repo hygiene for Asymmetric.al.
Use this as the default rulebook for any repo change or AL-### issue workflow.

**Applies when:** Any change in this repo, especially AL-### issues, branches, commits, and PRs.
**Do not use when:** Working outside this repo or discussing non-repo topics.

## Rules

- **Project name:** Asymmetric.al
- **Issue key format:** `AL-###`
- **Production branch:** `production` is the protected Vercel Production Branch. Use
  `bun run release:production`; do not push directly to `production`.
- **Legacy branch:** the canonical repository has no `main` branch; do not
  create or target one. Deny-only deployment configuration may still mention it.
- **Tech stack (reference):** Next.js App Router, React, TypeScript, Tailwind CSS,
  Supabase client libraries, package manager `bun`. Current workspace manifests
  and lockfile own exact versions; this rulebook does not pin a second version
  list.
- **TypeScript compiler and configuration:** `docs/ai/rules/typescript-future-proofing.md`.

### Label taxonomy (required for every issue)

- Complexity: `complexity:simple | complexity:easy | complexity:medium | complexity:hard`
- Readiness: `Ready` when fully specified (see `docs/agents/triage-labels.md`); the retired `status:*` labels are not used.
- Factory state: `factory:*`, applied only by the factory and only to in-flight work.
- Type: `type:bug | type:feature | type:chore | type:refactor | type:docs`
- Release: `release-blocker` (optional; an open issue with it blocks `bun run release:production`; see `docs/ops/production-release.md`).

**Rule:** Exactly one `type:*` and one `complexity:*` label. Readiness and factory-state labels are not required: an untriaged issue carries neither. Release labels are optional and do not count toward the type/complexity rule. Do not mix multiple labels from the same category.

### CI gate

- **Required CI is the whole-suite gate.** Every push to a same-repository
  pull request runs the whole unit suite, the whole acceptance suite, the
  `migrate` job, the browser smoke and the API contract check on clean
  machines, and the build of the apps the change calls for (every app on a
  pull request into `production`), and `develop` merges only when the
  required checks are green on the exact head. PR readiness is that state,
  read from GitHub, not a local run. Routine develop merges do not trigger
  Vercel deployments.
- **Local checks before a handback or a push are sized by the change**
  (owner's decision, 2 December 2026). Run all of these, and no whole suite:
  1. the tests you added or changed. Red before green stays the rule
     (`docs/ai/skills/tdd/SKILL.md`): this list sizes what you re-run, never
     whether your change has a test;
  2. every test file that names a file you changed:
     `node scripts/verify/tests-naming-changes.mjs --run` finds them,
     uncommitted changes included, and runs the ones the root Vitest
     configuration includes. It prints each other one as "not run here": run
     each of those with its own runner (a browser spec as item 3 says).
     `docs/ci.md`, "Local checks before a handback", says how a file is named;
  3. when you changed a screen or a route a person sees, the browser spec
     that drives it, by the command its CI step runs (the lookup is in the
     same section). A search for file names does not find it;
  4. every test that pins a symbol, option, script name, workflow step or
     database object you changed (grep `tests/` and `scripts/`);
  5. for a migration, the replay
     (`node scripts/verify/supabase-migrations.mjs`) and your own real-stack
     suites;
  6. `bun run ci:preflight -- --fast`, which `git push` runs too.
- Do not run `bun run test:unit`, `bun run test:acceptance`, `bun run check`
  or `bun run ci:preflight` without `--fast` on a machine you share with other
  agents: those are the suites CI runs, they take the machine from the others
  and they fail falsely under load. Nothing else is loosened: hooks stay on, a
  failing test is fixed and never skipped or deleted, a test you touched is
  run, and a check you did not run is not claimed. Say in the handback or the
  pull request what you ran, and that the whole suites are CI's.
- The full profile, `bun run ci:preflight`, stays the local mirror of CI's
  blocking stages (`-- --full` compiles every app). A push to `production`
  runs it, the Core factory's publish step runs it, and you may run it on a
  machine you do not share. It is not required before a pull request.
- Push gate: `git push` runs the fast profile (`bun run ci:preflight -- --fast`):
  formatting of the changed files, repository lint (`bun run lint`),
  typecheck of the affected workspaces, and the verifiers whose inputs the
  push changed (it prints a skip line for the others). It runs no unit, acceptance or build stage and
  neither `skills:verify` nor `verify:eslint`; required CI runs the suites
  and those two verifiers on every pull request, and the build when the
  change calls for one. It needs the network only
  for the shadcn upstream review, which runs for a push that changes one of
  its inputs, an empty or unreadable branch diff, or a review baseline or
  tsconfig chain that cannot be read. A release to `production` runs
  `-- --full`, and so does any other authorized push to it;
  `ASYM_PRE_PUSH_PROFILE=full` selects the full profile for any push.
- A failed stage prints the command that re-runs it alone; run that, fix,
  then rerun the whole profile.
- `docs/ci.md` owns the exact stage order of both profiles and the dated live
  GitHub required-context inventory.
- Run focused commands while iterating. Fix formatting with `bun run format`,
  then run the local checks above; required CI proves the whole suites.
- Documentation-only changes iterate on structural checks:
  `bun run format:check <files>`, plus `bunx vitest run tests/unit/docs` when
  an instruction, rulebook or skill changes. The PR gate is unchanged.
- Agent harnesses (Claude Code, Codex, Cursor) format and lint each edited file
  through `scripts/agent-hooks/after-edit.mjs` (Oxfmt plus untyped Oxlint via
  `tooling/quality/lint.mts --format json`). It applies no lint fixes and
  pre-commit checks without writing. Use `bun run fix -- <paths>` when ready,
  then run `bun run typecheck`, review, and stage again. In Claude Code and
  Codex, lint errors, fixable problems, each file Oxfmt reformatted (re-read
  it before the next edit) and any tool that did not run come back as hook
  context; Cursor's edit hook has no channel to the agent, so there they
  surface at commit. Because the edit hook runs untyped Oxlint only, a clean
  hook does not mean typed `bun run lint` (or the ESLint bridges) is clean.
  `ASYM_EDIT_HOOK=format` skips its lint step and `off` skips it. In Codex,
  review and trust the updated project hook in `/hooks` after the description
  changes.
- In VS Code use the recommended Oxc extension and select the workspace
  TypeScript version. Format on command. The six shadcn rules, two typed
  Query rules, and residual oracle/JS/React-compiler checks still run through
  ESLint bridges (`bun run lint:ui`, `bun run lint:query`, `bun run lint:residual`).
  See `docs/ai/rules/code-quality.md` for the full command and directive policy.
- If `next build` or `next dev` stops with a Next.js upgrade recommendation,
  rerun the same command once within five minutes, report the recommendation,
  and don't upgrade unasked.

### Review depth by risk

Size the review of a pull request by what its diff touches: the changed
paths, never the branch name or the title (owner's decision, 2 December
2026).

| Class    | The diff touches                                                                                                                                                                            | Review                                                                                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| High     | A high-risk area: the list below                                                                                                                                                            | An independent review and an adversarial read, both on the first head; one fix round; a confirmation that checks each named fix and attacks the fix round's new code; every review-bot comment triaged |
| Standard | Anything else that changes behaviour                                                                                                                                                        | One independent review, one fix round, one confirmation                                                                                                                                                |
| Light    | Documents only (never `docs/security/**`, never this rulebook or the OpenSpec requirement “Review Depth Follows What The Diff Touches”); CI scripts and workflow files in no high-risk area | One independent review; whoever merges reads the fix diff; of a review bot's comments, only those it labels major or critical                                                                          |

A path is high-risk by what it can do, so a new file of the same kind is High
without being listed here. The paths named are today's examples:

- **It holds money, identity or access:** money; identity and sessions;
  permissions, tenant isolation or row security; a migration;
  `docs/security/**`.
- **It runs with production secrets or write permission:** the release path
  (`scripts/release/**`, the push hook, `release.yml`, `release-source.yml`)
  and every script those run, wherever it lives
  (`scripts/github/install-postgresql-client.sh`, `canvas-prebuild.sh`
  and `prepare-apt.sh`, `scripts/supabase-cli.mjs`,
  `scripts/verify/supabase-migrations.mjs`,
  `scripts/sql/hosted-default-privileges.sql`); a workflow that holds a
  production secret or a write permission
  (`sync-vercel-production-env.yml`,
  `configure-resend-production-webhook.yml`, `qa-smoke-preview-deploy.yml`,
  `mirror-ci-images.yml`); and any edit of a workflow's `permissions:`, of
  the secrets it reads or of a pinned action.
- **It decides what a required check or the local gate runs:** a gate job,
  the definition of a required check, `scripts/verify/ci-preflight.mjs`,
  `scripts/verify/deployment-discipline.mjs`, `apps/*/vercel.json`.
- **It decides who must review, or how deep a review goes:**
  `.github/CODEOWNERS`, this rulebook (`docs/ai/rules/general.md`), and the OpenSpec requirement “Review Depth Follows What The Diff Touches”. An edit to any of them is High.
- **It is a test or a test helper that guards any of these:** a unit test or
  a browser spec of a high-risk area, and the helpers it stands on, such as
  those that sign a person in (`tests/e2e/helpers/demo-auth.ts`,
  `install-demo-session.ts`, `totp.ts`).

"Tests only" is not a class, and neither is "a helper": a change to the tests
or the test helpers that guard a high-risk area is High. No class skips the
independent review, and after a named last round only a blocking finding
holds a merge.

For same-repository pull requests into `develop`, CI compares GitHub’s test merge with its first parent, the `develop` commit for that run’s event. Re-running an older run repeats its answer even if `develop` has advanced, so use the class printed on the head that merges after branch protection requires it to catch up. That parent supplies the
classifier, [protected paths and terms](review-risk.json), and workflow and package
scripts used to identify dependencies. Workflow edits, unknown changes, and other
base branches receive High. The rule above decides the class and may assign a
lower class than the classifier recommends.

### File hygiene

- Keep changes minimal and localized to the task.
- Prefer small, atomic PRs.
- Do not manually edit generated files unless necessary.
- Write no comments in TypeScript or JavaScript source. The lint rule
  `core/no-comments` and `bun run verify:comments` enforce it; a directive
  that a tool reads is the only exception. Put a decision in the workspace's
  `docs/adr/` and a workaround in an issue. A file that already has comments
  may keep them but never gain one. To clear a section, use
  `docs/ai/skills/delete-comment/SKILL.md`.

### Documentation rule

- If build steps change, update `README.md` and `CONTRIBUTING.md`.

## Workflow

1. **Issue:** Every change starts with a GitHub issue (`AL-###`).
2. **Branch:** Create a feature branch from the issue (e.g., `feature/AL-123-description` or `fix/AL-123-bug`).
3. **Implementation:** Make precise changes; validate locally as needed.
4. **PR:** Open a PR referencing the issue; ensure CI gates pass.

## Checklists

### Issue checklist

- [ ] Issue uses `AL-###` format
- [ ] Exactly one `type:*` and one `complexity:*` label; `Ready` only when ready for an agent, and `factory:*` only from the factory

### PR checklist

- [ ] Branch is not a direct production push to `production`
- [ ] The local checks sized by the change were run and are named in the
      handback or the pull request; required CI is green on the exact head
- [ ] Changes are minimal and scoped

## Minimal examples

- Branch name: `feature/AL-123-add-metrics-card`
- Local check before a push: `bun run ci:preflight -- --fast`

## Common mistakes / pitfalls

- Skipping the issue or using a non-`AL-###` identifier
- Applying multiple labels from the same category
- Pushing directly to `production`
- Editing generated files without need
