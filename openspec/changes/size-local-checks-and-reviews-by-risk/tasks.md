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
- [ ] 1.6 Bring the skills and agent commands that still name the full
      profile as a step before a pull request into line (canonical sources
      under `docs/ai/skills` and `.cursor`, then `bun run skills:sync`):
      `implement`, `pr`, `review-and-ship`, `p3-mode`, `samson-factory`,
      `4-close-project`, `5-ship-working-tree`, `qa-foreman`,
      `openspec-guardian`, and the three app `AGENTS.md` files.

## 2. CI reports every failure in one run

- [ ] 2.1 Local Supabase Stack job and full browser job: every test step
      runs after an earlier one failed, the job stays red, a stack or server
      that did not start skips its steps.
- [ ] 2.2 Guest-giving journeys: no serial mode for the run CI makes.
- [ ] 2.3 The `migrate` job's test steps, when that job is split in two.

## 3. Faster rounds

- [ ] 3.1 The full browser job starts after the browser smoke.
- [ ] 3.2 `migrate` in two jobs under the same required check name.
- [ ] 3.3 The e-mail sign-in journeys in a job of their own.
- [ ] 3.4 The browser install retried on the image's mirror and canvas from
      its prebuilt binary (issue 2874 items 41 and 20).
- [ ] 3.5 The Web Studio step in a job of its own, and its fault found.

## 4. Release

- [ ] 4.1 The release command reads GitHub's required checks on the exact
      commit and runs no full profile of its own; the push hook reads release
      blockers again after its profile.

## 5. Verification

- [x] 5.1 `bun run openspec -- validate size-local-checks-and-reviews-by-risk --strict`
- [x] 5.2 `bun run verify:openspec-deltas` and `bunx vitest run tests/unit/docs`
- [ ] 5.3 Read the measures three days after the rule took effect: the share
      of pull request runs whose `ci-gate` failed (undo above one in five),
      handoffs that mention a test that passed alone, pushes that waited for
      the machine's load, and hours from a pull request's opening to its
      merge.
