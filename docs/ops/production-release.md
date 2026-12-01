# Production Release Guide

Use this guide when shipping the Asymmetric.al platform to production. The goal
is to keep production releases deliberate and keep Vercel build usage inside the
plan by avoiding debug loops on the production branch.

## Standard path

1. Do local implementation work on a non-production branch.
2. Merge or push validated work to `develop` for development.
3. Verify development behavior on the development URLs.
4. Run the production release command:

   ```bash
   bun run release:production
   ```

5. The push starts the **Release** workflow (`.github/workflows/release.yml`).
   Vercel's Git integration deploys nothing. After the owner
   [switches the job on](./release-job.md#switching-it-on), the run migrates
   the database, runs the catalog gates and the schema fingerprint, records
   the expected migration heads, then stages each affected app, checks its
   `/api/health/migrations` and promotes it without a rebuild. **Until then
   the run stops at its preflight and nothing deploys:** the database has no
   release health function and no environment marker, and production keeps
   serving its current deployment. See
   [the release job runbook](./release-job.md).
6. After the Release run is green, verify the exact commit:

   ```bash
   bun run verify:vercel-production -- --commit <sha>
   ```

## What the release command enforces

`bun run release:production` is the normal production path. It refuses to ship
unless the repo is in a release-ready state:

- current branch is `develop` or `production`
- working tree is clean
- no open issue carries the `release-blocker` label (checked before the
  preflight and again right before the push; see [Release blockers](#release-blockers))
- deployment discipline verifier passes
- full local `ci:preflight` passes
- `HEAD` did not move while those gates ran, and the index and the tracked
  files are the commit's when they have ended
- release HEAD is already reachable from the fetched `develop` branch
- deployment impact is summarized before pushing the commit the gates ran on
  to `origin/production`, by its name

The command sets an internal release env var so the pre-push hook can tell a
checked production release apart from an accidental direct push.

**One full profile per release (AL-2671).** The command runs the full local
profile itself, once, as it always did. Until 2 December 2026 the push it made
ran the same profile a second time in the pre-push hook. For the command's own
push, and for no other, the hook now skips that second run. It does so only
when the push updates `production` and nothing else, carries the release
marker and reason, and the command's proof holds: a file the command writes
after its profile has passed, in a fresh directory that only the releasing
person can enter, which names the commit, the time, the process that wrote it
and the remote it pushes to. The hook accepts it for exactly the commit and
the remote of the push being made, within fifteen minutes, while that process
is still running, and removes it when it does. A stale or a copied proof fits
no other commit, no other remote and no second push. In every other case the
hook behaves exactly as it did before: an ordinary push, a direct push to
`production`, a push to a mirror and the emergency push are unchanged.

What this proof is and is not: it tells the hook that the command already ran
the full profile on this commit; a person who forges it skips only the hook's
duplicate run, as `--no-verify` would, and GitHub's own protection of
`production` still requires the six checks.

**The gate ran on the commit.** The command compares Git's own record of the
moves of `HEAD` before its gates and after them, and refuses when `HEAD` moved
at any moment in between, even if it is back. What this does not see is a
tracked file that was edited and restored by hand while the gates ran: the
release checkout is the releasing person's alone for the length of the gate.

**The six required checks are GitHub's to require.** The command reads none of
them. GitHub's protection of `production` evaluates them on the commit at the
push and refuses a commit that is not green. Read them on the release pull
request's own runs before you start the command
([the release job runbook](./release-job.md), step 4).

What stays open: a `release-blocker` label applied after the last read and
before GitHub receives the push does not stop that release, since GitHub does
not enforce the label.

## Guardrails

- Direct `git push origin production` is blocked by `.husky/pre-push`.
- Non-production pushes run the fast preflight profile
  (`bun run ci:preflight -- --fast`). The release command runs the full
  profile with every app compiled, and so does the hook for any other
  authorized push to `production`.
- Emergency production pushes require a visible reason:

  ```bash
  ASYM_PRODUCTION_PUSH_BYPASS_REASON="restore previous production deploy" git push origin HEAD:production
  ```

  Use this only for urgent recovery. The normal release command is safer.

## Release blockers

An open issue in `Asymmetric-al/core` labeled `release-blocker` means "do not
release to production until this is closed". Apply the label to the issue to
block releases; close the issue or remove the label to lift the block. Pull
requests and closed issues carrying the label are ignored.

`bun run release:production` checks for blockers twice: right after the branch
and clean-worktree checks (before the slow gates), and again right before the
push, so a label applied during the preflight still stops the release. For the
command's own push the pre-push hook, when it has skipped its profile, reads
them a third time. When
blockers exist it prints each issue's number, title and URL and exits non-zero
without pushing. The logic lives in `scripts/release/release-blockers.mjs`.

The check fails closed. It refuses the release when it cannot prove there are
zero blockers: `gh` missing or not authenticated, a network, API or pagination
error, a timeout, unparseable output, or a missing `release-blocker` label. It
asks github.com, whatever host the environment names. A label answer that is
not the label, an issue row that lacks its state or its pull-request field, a
state other than open or closed and a pull-request field that is not an object
are refused like an API error, never read as "not open". An empty list is read
as "none open": the two commands issue 2277 accepted print nothing for none,
and its acceptance tests pin that.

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
