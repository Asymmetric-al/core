# Tasks

## 1. Instruction files

- [x] 1.1 State the local checks, required CI as the whole-suite gate and
      what the full profile is still for in `AGENTS.md`,
      `docs/ai/rules/general.md`, `docs/ai/rules/testing.md`,
      `CONTRIBUTING.md`, `README.md` and `contribution-workflow.md`.
- [x] 1.2 Add "Local checks before a handback" to `docs/ci.md` with the two
      searches.
- [x] 1.3 Change the fast profile's closing line, test first.
- [x] 1.4 Add "Review depth by risk" to `docs/ai/rules/general.md` and the
      reply rule to `docs/ai/rules/review-bots.md`.
- [x] 1.5 Cut a release from a branch that stays at the commit in
      `docs/ops/production-release.md`.
- [ ] 1.6 Bring the remaining skills, agent commands and guides that still
      name a whole suite or the full profile as a step before a pull request
      into line (canonical sources, then `bun run skills:sync`; never a
      mirror): `docs/ai/skills/{implement,pr,p3-mode,samson-factory}/SKILL.md`,
      `docs/ai/skills/p3-mode/references/{core-adapter,upstream}.md`,
      `docs/ai/skills/moai-library-shadcn/references/design-system-lint.md`,
      `.agents/skills/typescript-expert/SKILL.md` (an ecosystem skill: through
      its own refresh procedure),
      `.cursor/commands/{4-close-project,5-ship-working-tree}.md`,
      `.cursor/agents/{qa-foreman,openspec-guardian}.md`,
      `docs/guides/operations/eve-*.md`, `docs/ai/repo-groundtruth.md`,
      `docs/ai/skills/delete-comment/SKILL.md` (step 7 names the whole
      acceptance suite) and `docs/guides/development/build-runbook.md` (its
      local quality gate names the whole unit suite).
- [x] 1.7 Make the search for the test files that name a changed file a
      tested script, `scripts/verify/tests-naming-changes.mjs`: no empty and
      no one-word pattern, uncommitted and untracked changes covered, a
      manifest's guard tests named, an index file found by its folder and a
      workspace file by its package's alias.
- [x] 1.8 State the high class by what a path can do, and bring the files an
      agent loads for ordinary work into line: the `vitest` skill, the three
      app `AGENTS.md` files, `docs/guides/development/contributing.md`,
      `docs/guides/development/code-review-and-ownership.md` and
      `.cursor/rules/async-qa-foreman.mdc`.

## 2. CI reports every failure in one run

- [x] 2.1 Local Supabase Stack job and full browser job: every test step
      runs after an earlier test failed and never after the setup it needs
      failed, the job stays red, a stack or server that did not start skips
      its steps (pull request 2936).
- [x] 2.2 Guest-giving journeys: no serial mode for the run CI makes (pull
      request 2937).
- [ ] 2.3 The `migrate` job's test steps, when that job is split in two.

## 3. Faster rounds

- [x] 3.1 The full browser job starts after the browser smoke (pull request
      2935).
- [ ] 3.2 `migrate` in two jobs under the same required check name.
- [ ] 3.3 The e-mail sign-in journeys in a job of their own.
- [ ] 3.4 The browser install retried on the image's mirror and canvas from
      its prebuilt binary (issue 2874 items 41 and 20).
- [ ] 3.5 The Web Studio step in a job of its own, and its fault found.

## 4. Release

- [ ] 4.1 The release command pushes the commit its gates ran on, by its
      name, computes the deployment impact for that commit, and refuses
      before the push when the checkout is no longer that commit. Its read of
      the release blockers refuses what it cannot read. The pre-push hook's
      own full run at the push stays, and GitHub's protection of `production`
      is what requires the six checks.
- [ ] 4.2 One local run of the full profile per release instead of two: a
      new design, with evidence that does not come from a file on the
      releasing machine, through the full review chain. Not started.

## 5. Verification

- [x] 5.1 `bun run openspec -- validate size-local-checks-and-reviews-by-risk --strict`
- [x] 5.2 `bun run verify:openspec-deltas` and `bunx vitest run tests/unit/docs`
- [ ] 5.3 Read the measures three days after the rule took effect: the share
      of pull request runs whose `ci-gate` failed (undo above one in five),
      handoffs that mention a test that passed alone, pushes that waited for
      the machine's load, and hours from a pull request's opening to its
      merge.
