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

- **Required CI is the whole-suite gate.** Every push to a pull request runs
  the whole unit suite, the whole acceptance suite, the builds, the `migrate`
  job and the browser smoke on clean machines, and `develop` merges only when
  the required checks are green on the exact head. PR readiness is that
  state, read from GitHub, not a local run. Routine develop merges do not
  trigger Vercel deployments.
- **Local checks before a handback or a push are sized by the change**
  (owner's decision, 2 December 2026). Run all of these, and no whole suite:
  1. the tests you added or changed. Red before green stays the rule
     (`docs/ai/skills/tdd/SKILL.md`): this list sizes what you re-run, never
     whether your change has a test;
  2. every test file that names a file you changed (the search is in
     `docs/ci.md`, "Local checks before a handback");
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
  formatting of the changed files, lint and typecheck of the affected
  workspaces, and the verifiers whose inputs the push changed (it prints a
  skip line for the others). It runs no unit, acceptance or build stage;
  required CI runs those on every pull request. It needs the network only
  for the shadcn upstream review, which runs for a push that changes one of
  its inputs, an empty or unreadable branch diff, or a review baseline or
  tsconfig chain that cannot be read. A push to `production` runs
  `-- --full`, and `ASYM_PRE_PUSH_PROFILE=full` selects the full profile for
  any push.
- A failed stage prints the command that re-runs it alone; run that, fix,
  then rerun the whole profile.
- `docs/ci.md` owns the exact stage order of both profiles and the dated live
  GitHub required-context inventory.
- Run focused commands while iterating. Fix formatting with `bun run format`,
  then run the local checks above; required CI proves the whole suites.
- Documentation-only changes iterate on structural checks:
  `bunx prettier --check <files>`, plus `bunx vitest run tests/unit/docs` when
  an instruction, rulebook or skill changes. The PR gate is unchanged.
- Agent harnesses (Claude Code, Codex, Cursor) format and lint each edited file
  through `scripts/agent-hooks/after-edit.mjs`. It applies no ESLint fixes
  (pre-commit does, once the code is complete). In Claude Code and Codex, lint
  errors, fixable problems, each file Prettier reformatted (re-read it before
  the next edit) and any tool that did not run come back as hook context;
  Cursor's edit hook has no channel to the agent, so there they surface at
  commit. It lints with the root configuration, so a clean hook does not mean
  `turbo run lint` is clean. `ASYM_EDIT_HOOK=format` skips its lint step and
  `off` skips it.
- If `next build` or `next dev` stops with a Next.js upgrade recommendation,
  rerun the same command once within five minutes, report the recommendation,
  and don't upgrade unasked.

### Review depth by risk

Size the review of a pull request by what its diff touches: the changed
paths, never the branch name or the title (owner's decision, 2 December
2026).

| Class    | The diff touches                                                                                                                                                                                                                                                                                | Review                                                                                                                                                                                                 |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| High     | Money; identity and sessions; permissions, tenant isolation or row security; a migration; `docs/security/**`; the release path (`scripts/release/**`, the push hook, `release.yml`, `release-source.yml`, a gate job or the definition of a required check); or a test that guards any of these | An independent review and an adversarial read, both on the first head; one fix round; a confirmation that checks each named fix and attacks the fix round's new code; every review-bot comment triaged |
| Standard | Anything else that changes behaviour                                                                                                                                                                                                                                                            | One independent review, one fix round, one confirmation                                                                                                                                                |
| Light    | Documents only (never `docs/security/**`); CI scripts and workflow files that touch no gate job, no required check's definition and no release step                                                                                                                                             | One independent review; whoever merges reads the fix diff; of a review bot's comments, only those it labels major or critical                                                                          |

"Tests only" is not a class: a change to tests that guard money, identity or
permissions is High. No class skips the independent review, and after a
named last round only a blocking finding holds a merge.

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
