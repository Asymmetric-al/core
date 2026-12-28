# Eve GitHub review operations

The Eve GitHub review channel is implemented but remains inert while the global
Eve release switch is off. Configure and verify it before launch; do not enable
release as part of setup.

A configured channel starts to post reviews as soon as Eve is released and its
policy, budget and switches allow it.

## GitHub App permissions

Grant the smallest repository permission set for #430:

- Metadata: read (implicit GitHub App repository metadata)
- Organization members: read (active, including private, membership lookup)
- Contents: read (PR ref and base checkout)
- Pull requests: write (one `COMMENT` review containing summary and inline
  findings)

Subscribe the App to `pull_request`, `issue_comment`, and
`pull_request_review_comment`. Point the webhook at
`https://<eve-runtime-host>/eve/v1/github`.

Do not grant Actions, Checks, Issues, Administration, Deployments, Environments,
Secrets, or Workflows write permissions for #430. Later GitHub operations must
arrive through their separately reviewed slices.

## Runtime configuration

Preferred hosted configuration uses Vercel Connect as described by the
installed Eve 0.25.1 GitHub-channel documentation. Set
`EVE_GITHUB_CONNECT_UID` to the attached connector UID; Core then delegates
installation-token rotation and inbound verification to Connect. Direct GitHub
App credentials are the supported fallback through server-only values:

- `GITHUB_APP_ID`
- `GITHUB_APP_PRIVATE_KEY`
- `GITHUB_WEBHOOK_SECRET`
- `GITHUB_APP_SLUG` (or `EVE_GITHUB_APP_SLUG` as the display override)
- `EVE_GITHUB_TENANT_ID`
- `EVE_GITHUB_ACTOR_PROFILE_ID`
- `EVE_APPROVED_COMMAND_APP_IDS` (optional numeric App IDs; empty denies bot
  comment commands)

The repository permission lookup uses `Metadata: read`; the organization
membership lookup requires `Members: read`. If either lookup is unavailable,
the triggering command fails closed before a model turn. App IDs come from
GitHub's signed `performed_via_github_app` event metadata, never a bot name.
Earlier comments, diff text, CI logs, and fetched documents stay untrusted
source material when a member invokes Eve on a thread.

The tenant and profile IDs must identify the platform-owned profile whose
policy budget is charged. They never replace the verified GitHub sender: every
audit retains that sender as the accountable initiator.

The runtime also requires the existing Supabase server configuration so it can
read governance and persist #419/#423 records. No GitHub credential, Supabase
service-role value, or environment file is mounted into the sandbox.

## Verification before release

1. Run `bun run --cwd packages/eve-runtime info` and confirm `channels/github.ts`
   resolves to `/eve/v1/github` with zero discovery diagnostics.
2. Run `bun run --cwd packages/eve-runtime build`.
3. Deliver a signed `ping`; expect a successful acknowledgement and no model
   turn.
4. With release off, deliver a signed PR event; expect no GitHub review and a
   blocked governance decision.
5. In a non-production verification environment with every required gate
   deliberately enabled, use a synthetic PR containing one ordinary file and
   one protected path. Confirm one bot `COMMENT` review contains the summary,
   inline finding, visible protected-area scan, and accountable sender.
6. Confirm #419 contains started/succeeded records with the bot actor, GitHub
   sender initiator, review role, head SHA, policy result, and fingerprints but
   no review text.
7. Enable `github_actions`, `active_runs`, `all_automation`, or emergency-off and
   confirm the next trigger produces no review.
8. Replay the completed turn in the same session against the same repository,
   pull request and head commit. Confirm the hidden review marker matches the
   run UUID in both audit rows and Eve posts no duplicate. A new session, turn
   or head commit gets its own marker, even on the same pull request.
   Redelivering a webhook from GitHub starts a new turn, so it can post a second
   review.

## Emergency response

Set the global emergency stop, `active_runs`, or `github_actions` in Mission
Control. `active_runs` stops every governed Eve action, and `github_actions`
stops only the GitHub ones. If the runtime itself must be isolated, disable the
Vercel deployment or detach the GitHub App trigger. Dismiss an incorrect bot
review in GitHub; no #430 path can merge or modify PR state.

Eve reads this saved state before it starts to publish a review. It reads the
state again after it has searched the earlier reviews, right before it sends the
new one. The second read also covers `production_writes`. If either read finds a
stop, or cannot read the state, Eve sends no review and records a `blocked`
audit event with the reason. A review that has already passed its second read
can still reach GitHub, because Eve may still fetch an installation token and
GitHub has to answer. Check the pull request after you set a stop.

Webhooks skipped while a stop is set are not replayed when you clear it. For
each pull request that still needs a review, mention Eve on it or push a new
commit.
