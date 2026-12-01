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
- no open issue carries the `release-blocker` label (checked at the start,
  again right before the push, and a third time by the push itself; see
  [Release blockers](#release-blockers))
- deployment discipline verifier passes
- GitHub's six required checks are green on the exact commit, read from the
  own runs of the open pull request into `production`, with no unfinished,
  failed or cancelled check of those names on the commit
  (`bun run verify:release-required-checks -- --commit <sha>`; details in
  [docs/ci.md](../ci.md#production-release-guard))
- that read is made for exactly one open pull request into `production` whose
  head is the commit; a second pull request at that commit, or another open
  pull request from the same branch, refuses
- the remote pushes to `Asymmetric-al/core` on github.com, and every read of
  GitHub names that host
- the release commit is already reachable from the fetched `develop` branch,
  is not what `production` already has, and is a fast-forward of it
- deployment impact is summarized before the push
- the pre-push hook answers a dry-run probe, which proves that the push will
  run the full local profile; with no answer the release is refused
- the push names the commit that was checked, never `HEAD`, and the checkout
  is still at that commit and clean

The command sets an internal release env var so the pre-push hook can tell a
checked production release apart from an accidental direct push.

The command runs no local `ci:preflight` of its own (AL-2671). The push it
makes runs the full profile once, in the pre-push hook, with every app
compiled. The hook refuses unless the checkout is at the commit being pushed
and clean, before and after the profile. When the profile has passed, the hook
reads the required checks and the pull request again, compares that reading
with the command's first (another pull request, another run or another
attempt refuses), and reads release blockers a last time before the push
leaves the machine. Until 2 December 2026 the command ran the same profile
itself first, so a release ran it twice.

Run the command on a local branch named `develop` (or `production`) that sits
exactly at the commit to release; it refuses any other branch name. The
checkout needs the repository's hooks (`bun install` installs them; leave
`HUSKY` unset): without them the command refuses, because the push would run
no local profile.

What stays open after the hook's last read: a `release-blocker` label applied,
a required check re-run or the pull request closed in the seconds between that
read and GitHub receiving the push is not seen locally. GitHub still enforces
the six required checks at the push. It does not enforce the label: a label
applied that late does not stop that release.

## Guardrails

- Direct `git push origin production` is blocked by `.husky/pre-push`.
- Non-production pushes run the fast preflight profile
  (`bun run ci:preflight -- --fast`); a production push from the release
  command runs the full profile with every app compiled.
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

`bun run release:production` checks for blockers right after the branch and
clean-worktree checks (before the other gates) and again right before the
push. The push's own full profile takes about twenty minutes, so the pre-push
hook reads the label a third time when that profile has passed: a label
applied while it ran still stops the release. A label applied after that
third read does not. An issue row that lacks its state or its pull-request
field is refused like an API error, never read as "not open". When
blockers exist it prints each issue's number, title and URL and exits non-zero
without pushing. The logic lives in `scripts/release/release-blockers.mjs`.

The check fails closed. It refuses the release when it cannot prove there are
zero blockers: `gh` missing or not authenticated, a network, API or pagination
error, a timeout, unparseable output, or a missing `release-blocker` label.

- **Auth:** the check uses your existing `gh` CLI login. Run `gh auth status`
  before releasing. The repo holds no token and the script never reads one.
- **Dry runs:** `--dry-run` is gated the same way and refuses while a blocker is
  open. It reads the required checks too; it runs no full profile, which
  belongs to the push.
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
