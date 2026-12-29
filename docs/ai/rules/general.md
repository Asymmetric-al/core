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
- Factory state: `factory:*`, applied only by the Samson workflow and only to in-flight work.
- Type: `type:bug | type:feature | type:chore | type:refactor | type:docs`
- Release: `release-blocker` (optional; an open issue with it blocks `bun run release:production`; see `docs/ops/production-release.md`).

**Rule:** Exactly one `type:*` and one `complexity:*` label. Readiness and factory-state labels are not required: an untriaged issue carries neither. Release labels are optional and do not count toward the type/complexity rule. Do not mix multiple labels from the same category.

### CI gate

- During a coordinated `develop` intake trial, record when a revision is
  ready **before** waiting for a place. Check with the delivery coordinator
  before opening a PR (including a draft), pushing an update to an open PR
  or restarting checks. Use the [delivery runbook](../../delivery-pilot.md).
  Continue independent review and local work while waiting. A snapshot
  never grants authority to enqueue, cancel or retry work.

- **Required CI is the whole-suite gate.** Except into `production` (which also
  builds every app) or from a fork, a push to a pull request runs only the fast
  checks and the build of the apps the change calls for. The merge queue runs the whole unit suite, the whole acceptance suite, the
  `migrate` job, the browser smoke and the API contract check once, on clean
  machines, before the change lands. `develop` merges only when the
  required checks are green on the exact head. PR readiness is that state,
  read from GitHub, not a local run. A ready pull request goes into the
  merge queue (**Merge when ready**; from a shell, the `enqueuePullRequest`
  call in `docs/ci.md`, "Live required checks"):
  GitHub runs the required checks on its merge with `develop` and
  merges it when they pass, and refuses a direct merge. Do not update a
  branch only because it is behind `develop`. Routine develop merges do not
  trigger Vercel deployments.
- **Local checks before a handback or a push are sized by the change**
  (owner's decision, 2 December 2026). Run all of these, and no whole suite:
  1. the tests you added or changed. Red before green stays the rule
     (`docs/ai/skills/tdd/SKILL.md`): this list sizes what you re-run, never
     whether your change has a test;
  2. every test file that names a file you changed:
     `node scripts/verify/tests-naming-changes.mjs --run` finds them,
     uncommitted changes included, and runs the ones the root Vitest
     configuration includes. The required `affected-tests` job runs the same
     command on the pull request. It prints each other one as "not run here": run
     each of those with its own runner (a browser spec as item 3 says).
     `docs/ci.md`, "Local checks before a handback", says how a file is named;
  3. when you changed a screen or a route a person sees, the browser spec
     that drives it, by the command its CI step runs (the lookup is in the
     same section). A search for file names does not find it. For a change to
     Web Studio the required `affected-cms` job runs its specs on the pull
     request;
  4. every test that pins a symbol, option, script name, workflow step or
     database object you changed (grep `tests/` and `scripts/`);
  5. for a migration, the replay
     (`node scripts/verify/supabase-migrations.mjs`) and your own real-stack
     suites. The required `affected-database` job runs both on the pull
     request, with the suites that read the whole schema;
  6. the fast profile (`bun run ci:preflight -- --fast`), which `git push`
     runs itself: do not run it separately before a push.
- Do not run `bun run test:unit`, `bun run test:acceptance`, `bun run check`
  or `bun run ci:preflight` without `--fast` on a machine you share with other
  agents. These commands can monopolize the machine and fail under load.
  CI runs the full unit and acceptance suites. Keep hooks enabled, run
  every test you touched and fix failures without skipping or deleting tests.
  State which checks you ran and which ran in CI.
- The full profile, `bun run ci:preflight`, stays the local mirror of CI's
  blocking stages (`-- --full` compiles every app). A push to `production`
  runs it, the Samson workflow's publish step runs it, and you may run it on a
  machine you do not share. It is not required before a pull request.
- Push gate: `git push` runs the fast profile (`bun run ci:preflight -- --fast`)
  automatically, so do not run it yourself first: formatting of the changed
  files, lint of the changed files and the affected workspaces (the whole
  repository when lint configuration or shared lint tooling changes),
  typecheck of the affected workspaces, and the verifiers whose inputs the
  push changed (it prints a skip line for the others). It runs no unit, acceptance or build stage and
  skips `skills:verify`, `verify:comments` and `verify:supabase-client-inventory`.
  For changes to `.gitignore`, `.eslintignore` or lint suppression files it runs
  `verify:eslint` inside the lint stage before full lint. Required CI runs the
  whole-repository lint and those verifiers on every pull request, and the
  build when the change calls for one. The merge queue runs the suites. The shadcn upstream review
  is a separate manual check. A release to `production` runs
  `-- --full`, and so does any other authorized push to it;
  `ASYM_PRE_PUSH_PROFILE=full` selects the full profile for any push.
- A failed stage prints the command that re-runs it alone; run that, fix,
  then rerun the whole profile.
- One thread watches a pull request: the one that will merge it. When you hand a
  pull request over, stop watching it first. Before you act on a notice, read the
  state on GitHub now. When several notices wait for one pull request, act only
  on the newest.
- `docs/ci.md` owns the exact stage order of both profiles and the dated live
  GitHub required-context inventory.
- Run focused commands while iterating. Fix formatting with `bun run format -- <paths>`,
  then run the local checks above; the merge queue proves the whole suites.
- Documentation-only changes iterate on structural checks:
  `bun run format:check <files>`, plus `bunx vitest run tests/unit/docs` when
  an instruction, rulebook or skill changes. The PR gate is unchanged.
- Claude Code, Codex and Cursor register `scripts/agent-hooks/after-edit.mjs`
  for Oxfmt and untyped JS/TS lint feedback on eligible edits. The script
  emits additional context for Claude Code and Codex and writes to stderr
  for Cursor. In Codex, review and trust the project hook in `/hooks` after its
  description changes. `ASYM_EDIT_HOOK=format` skips lint and `off` skips the
  hook. Re-read reformatted files. If feedback is missing in a native or T3
  session, use the explicit checks in `docs/ai/rules/code-quality.md`.
  Pre-commit checks without writing. After `bun run fix -- <paths>`, review
  the diff, run `bun run typecheck` and affected tests, then stage again.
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

| Class    | The diff touches                                                                                                                                                                                              | Review                                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| High     | A high-risk area: the list below                                                                                                                                                                              | An independent review and an adversarial read, both on the first head; one fix round; a confirmation that checks each named fix and attacks the fix round's new code |
| Standard | Anything else that changes behaviour                                                                                                                                                                          | One independent review, one fix round, one confirmation                                                                                                              |
| Light    | Documents only (never `docs/security/**`, never this rulebook, `review-bots.md` or the OpenSpec requirement “Review Depth Follows What The Diff Touches”); CI scripts and workflow files in no high-risk area | One independent review; whoever merges reads the fix diff                                                                                                            |

In every class, each finding of a review bot is checked, then fixed if it is
true or answered with proof if it is not, and its thread is resolved before the
merge (owner's decision, 29 December 2026; `docs/ai/rules/review-bots.md`,
"Answering a review bot's findings").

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
  `.github/CODEOWNERS`, this rulebook (`docs/ai/rules/general.md`), `docs/ai/rules/review-bots.md`, and the OpenSpec requirement “Review Depth Follows What The Diff Touches”. An edit to any of them is High.
- **It is a test or a test helper that guards any of these:** a unit test or
  a browser spec of a high-risk area, and the helpers it stands on, such as
  those that sign a person in (`tests/e2e/helpers/demo-auth.ts`,
  `install-demo-session.ts`, `totp.ts`).

"Tests only" is not a class, and neither is "a helper": a change to the tests
or the test helpers that guard a high-risk area is High. No class skips the
independent review. After a named last round only a blocking finding of a
reviewer holds a merge. A review bot's findings follow the rule above.

For same-repository pull requests into `develop`, CI compares GitHub’s test merge with its first parent, the `develop` commit for that run’s event. Re-running an older run repeats its answer even if `develop` has advanced. Since 19 December 2026 `develop` merges through the merge queue and no longer makes a branch catch up, so use the class printed on the head you add to the queue, and update the branch first when `develop` has since changed a file the pull request touches (the class reads each changed file whole), the classifier, the protected paths or the scripts it reads. Nothing reads the class again after a pull request joined the queue: when an entry ahead of it changes one of those, take it out of the queue, wait until that entry has merged or left the queue, update the branch and classify it again. That parent supplies the
classifier, [protected paths and terms](review-risk.json), and workflow and package
scripts used to identify dependencies. Workflow edits, unknown changes, and other
base branches receive High. The rule above decides the class and may assign a
lower class than the classifier recommends.

During the pilot, record the classifier's reason separately from the
independent reader's risk decision. Identify the protected effect or mark
the impact unknown. Keep unknown impact High pending review. Combine
accepted feedback and actionable test failures into one repair when
practical. Confirm the repair against the new head. The review depth,
base refresh and discussion requirements above still apply.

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
- [ ] Exactly one `type:*` and one `complexity:*` label; `Ready` only when ready for an agent, and `factory:*` only from the Samson workflow

### PR checklist

- [ ] Branch is not a direct production push to `production`
- [ ] The local checks sized by the change were run and are named in the
      handback or the pull request; required CI is green on the exact head
- [ ] Changes are minimal and scoped

## Minimal examples

- Branch name: `feature/AL-123-add-metrics-card`
- Push gate: `git push` (it runs `bun run ci:preflight -- --fast` itself)

## Common mistakes / pitfalls

- Skipping the issue or using a non-`AL-###` identifier
- Applying multiple labels from the same category
- Pushing directly to `production`
- Editing generated files without need
