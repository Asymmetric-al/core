# Production Release Guide

Use this guide when shipping the Asymmetric.al platform to production. The goal
is to keep production releases deliberate and keep Vercel build usage inside the
plan by avoiding debug loops on the production branch.

## Standard path

1. Do local implementation work on a non-production branch.
2. Merge or push validated work to `develop` for development.
3. Follow [An ordinary release, in order](./release-job.md#an-ordinary-release-in-order).
   Production and development share a database until WP11. Rehearse pending
   migrations on disposable preview. Refresh development after release.
4. Choose the commit of `develop` to release and open a draft pull request into
   `production` from a branch that stays at that commit (for example
   `release/<date>`, created at the commit). `develop` is not frozen: a pull
   request from `develop` itself would move with every merge and restart its
   checks, and merges after the chosen commit wait for the next release. Wait
   until `production`'s six required checks are green on that exact commit by
   the pull request's own runs, and never cancel a run on it. Open the pull
   request against `production` from the start, and open no other pull request
   from that branch or commit: one into any other base skips the long tests on
   the same commit.
5. Complete the [pre-release checks](./release-job.md#an-ordinary-release-in-order)
   before starting the command. It pushes automatically after its gates.
   Use a clean checkout whose `develop` is at the chosen commit.

   ```bash
   bun run release:production
   ```

6. The push starts the **Release** workflow (`.github/workflows/release.yml`).
   Vercel's Git integration deploys nothing. The workflow migrates the
   database, checks the catalog and fingerprint, records both heads, then
   stages and checks the selected apps before promoting them one at a time.
   Follow [partial promotion recovery](./release-job.md#if-a-promotion-fails-part-way)
   if promotion stops.
7. After the Release run is green, [sign in first and complete the checks](./release-job.md#an-ordinary-release-in-order),
   including verification of the deployed commit.

   ```bash
   bun run verify:vercel-production -- --commit <sha>
   ```

   The verifier expects the chosen SHA on every project. For a skipped app,
   [check its recorded live build](./deploy-checklist.md#4-post-deploy-monitoring-within-30-minutes).

## What the release command enforces

`bun run release:production` is the normal production path. It refuses to ship
unless the repo is in a release-ready state:

- current branch is `develop` or `production`
- working tree is clean
- no open issue carries the `release-blocker` label (checked before the
  preflight and again right before the push; see [Release blockers](#release-blockers))
- deployment discipline verifier passes
- full local `ci:preflight` passes
- release HEAD is already reachable from the fetched `develop` branch
- deployment impact is summarized for the commit the gates ran on
- right before the push, `HEAD` is still that commit and no tracked file or
  index entry differs from it
- that commit is pushed to `origin/production` by its object id, never `HEAD`

The command sets an internal release env var so the pre-push hook can tell a
checked production release apart from an accidental direct push.

**The push is the commit the gates ran on (AL-2671).** The command reads the
commit once, at its start, and everything after uses that commit: the check
against `develop`, the deployment impact and the push
(`<commit>^{commit}:refs/heads/production`). That form can only be the commit
object: a branch or a tag that carries the same hexadecimal name cannot stand
in for it. A `HEAD` that has moved, or a tracked file that differs, when the
gates have ended is a refusal, and nothing is pushed.

**Two full runs, as before.** The command runs the full local profile itself,
and the pre-push hook runs it again at the push. The second run is the check
that the tree being pushed is the tree that was tested. GitHub's protection of
`production` requires the six checks on the commit at the push; the command
reads none of them, so read them on the release pull request's own runs before
you start it ([the release job runbook](./release-job.md), step 4).

What stays open: between the command's last check and the hook's run the
checkout could be moved by hand. The hook then tests what is checked out while
the commit the command named is pushed. The release checkout is the releasing
person's alone for the length of the release.

## Guardrails

- Direct `git push origin production` is blocked by `.husky/pre-push`.
- Non-production pushes run the fast preflight profile
  (`bun run ci:preflight -- --fast`); a production push from the release
  command runs the full profile with every app compiled.
- Emergency production pushes require a visible reason:

  ```bash
  ASYM_PRODUCTION_PUSH_BYPASS_REASON="emergency forward fix for <incident>" git push origin HEAD:production
  ```

  Use only for an urgent forward fix. This skips the release-blocker
  checks. Never push an older commit or remove applied migrations from
  replay. For an app rollback after completed promotion, follow the
  [Instant Rollback limits](./release-job.md#if-a-promotion-fails-part-way).

## Release blockers

An open issue in `Asymmetric-al/core` labeled `release-blocker` means "do not
release to production until this is closed". Apply the label to the issue to
block releases; close the issue or remove the label to lift the block. Pull
requests and closed issues carrying the label are ignored.

`bun run release:production` checks for blockers twice: right after the branch
and clean-worktree checks (before the slow gates), and again right before the
push, so a label applied during the preflight still stops the release. When
blockers exist it prints each issue's number, title and URL and exits non-zero
without pushing. The logic lives in `scripts/release/release-blockers.mjs`.

The check fails closed. It refuses the release when it cannot prove there are
zero blockers: `gh` missing or not authenticated, a network, API or pagination
error, a timeout, unparseable output, or a missing `release-blocker` label. It
asks github.com, whatever host the environment names. A label answer that is
not the label or whose name is not a text, an issue row that lacks its state
or its pull-request field, a state other than open or closed and a
pull-request field that is neither `null` nor an object are refused like an
API error, never read as "not open". In that field `null` is an ordinary
issue, which counts as a blocker, and an object is a pull request, which is
left out. An empty list is read as "none open": the two commands issue 2277
accepted print nothing for none, and its acceptance tests pin that. For the
same reason an answer that is no list and that the accepted filter turns into
nothing (an empty object) cannot be told from an empty list.

- **Auth:** the check uses your existing `gh` CLI login. Run `gh auth status`
  before releasing. The repo holds no token and the script never reads one.
- **Dry runs:** `--dry-run` is gated the same way and refuses while a blocker is
  open.
- **No override:** there is no override flag or variable. The only way past a
  blocker is to close the issue or remove the label, both visible in the issue
  timeline.
- **Emergency push:** a direct push with `ASYM_PRODUCTION_PUSH_BYPASS_REASON`
  (see [Guardrails](#guardrails)) is not gated by release blockers. It stays a
  recovery path that does not depend on the GitHub API.

If the label is ever deleted, every release refuses until a maintainer recreates
it:

```bash
gh label create release-blocker --repo Asymmetric-al/core --color B60205 --description "Open issue blocks bun run release:production until closed"
```

## Deployment cost rules

- Do not debug by pushing repeated fix commits to `production`.
- Keep app-only changes app-local when possible so ignored-build gating can skip
  unaffected projects.
- Shared runtime/build changes intentionally build all three projects.
- Run `bun run verify:deployment-discipline` after changing Vercel config,
  branch protection, GitHub workflows, or release scripts.
- Run `bun run verify:vercel-build-controls` after changing Vercel monorepo
  build controls, affected-project settings, or app `vercel.json` commands.
- Production builds run on Vercel from the exact commit, created through the
  API by the Release workflow and promoted without a rebuild once their health
  check passes. Only apps whose files changed since the commit each production
  domain serves are built.
- Migrations reach a hosted database only through the Release workflow.
  `bun run db:migrate:hosted` refuses; the workflow is the only holder of
  migration credentials.
