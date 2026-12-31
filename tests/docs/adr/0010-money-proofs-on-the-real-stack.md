# 0010. Money proofs on the real stack: direct refund guards, a frozen receipt, recording states, and the frozen assertions they replace

**Status:** Recorded on 2026-12-10 with AL-2681 (test-signal lanes T-B1 and
T-B2, from the test-signal audit of 10 December). Source comments are banned
since AL-2676 ([#2751](https://github.com/Asymmetric-al/core/issues/2751)),
so the reasons that record D-18 of the implementation record would have put in
each frozen file are written here and in each edited test's title. It
describes the code as it is and ratifies no product intent. Accepted platform
intent is in [`docs/adr/`](../../../docs/adr/README.md).

## Context

The audit applied one wrong version at a time to the money commands and found
guards that no test saw: removing them left every suite green, or only one
test failed. The SQL was correct; the signal was missing. Each new case below
was shown to fail under the wrong version it names and to pass on the real
code, and the frozen assertions it sits beside or replaces were shown to stay
green under those wrong versions. The pull request text holds the probe
table.

## Decisions

1. **The direct refund commands carry their own guards (plan 1145 to 1147,
   1152).**
   `tests/unit/acceptance/issue-2681/wp8c2-direct-refund-guards.realstack.acceptance.test.ts`
   calls `public.request_gift_refund` and `public.apply_posted_gift_item`
   (`refund`) as the signed-in API role with real staff assignments, never as
   a superuser. A development staff member without `contributions.run_refunds` is
   refused `42501` under `no_approval_required` with nothing reserved, queued
   or itemized; an administrator under the default policy (one approver since
   AL-2896) gets the refund queued at once; under `separation_of_duties` the
   answer is `approval_required` with nothing reserved; an open dispute
   refuses both commands. Each case has a positive control on
   the same gift. The local reconciliation check reports its findings while
   a digest of every row of the organization, with each row's `xmin`, stays
   the same inside the check's own transaction. The digest covers every table
   with a `tenant_id` column in the `public`, `private`, `authz`, `platform`
   and `tenant_guard` schemas, read from the catalog, and the test asserts
   that this list contains every table a posting function writes (also read
   from the catalog), `private.posted_item_commands` and the refund
   reservation tables among them. The check is signed in once, before the
   first digest, so its own session rows are not counted as a change.
2. **A stored receipt does not change after a profile change (plan 1140).**
   `tests/unit/acceptance/issue-2681/wp8b-receipt-after-profile-change.realstack.acceptance.test.ts`
   runs the real receipt render job, the donor's own
   `update_donor_portal_profile` command and the donor receipt route. Two
   outside services are stand-ins: the PDF provider returns a PDF whose body
   is the template's HTML, so the stored bytes show the facts they were made
   from, and Storage is an in-memory bucket that writes the
   `storage.objects` row Storage writes, which `gift_receipt_file_finish`
   reads. The route and the job read through their own connections, so the
   fixture is committed. A second organization's posted gift leaves an older
   receipt file pending in the queue. While the job runs, another connection
   holds a key-share lock on every open file except this test's, so the
   claim (`FOR UPDATE … SKIP LOCKED`) takes this file only; the test asserts
   it claimed exactly this file and that the other organization's file is
   still pending and unclaimed. Each of the three new files removes what it
   made (organizations with every row that carries their `tenant_id`, the
   stored object, and the sign-in users) through
   `money-proofs-lane-harness.ts`, and asserts that nothing is left.
3. **A payment is recorded whatever state the organization or its account is
   in (plan 1137, 1156, 1157, 1161, 1169).**
   `tests/unit/acceptance/issue-2681/wp8a-recording-states.realstack.acceptance.test.ts`
   shows that a suspended organization and a restricted account still apply
   a payment (one observation, one staged gift in `needs_review`) while new
   intake is refused; a disconnected account refuses intake; a signed-in
   email match links no account; an exhausted payment event raises its
   dead-letter task; and a reclaimed dispatch worker cannot complete. These
   are second assertions beside single killers: `n5-2-signed-in-checkout`
   (restricted intake), `wp8a-rest1-identity` row 271 (email match) and
   `wp8a-part1` R36 (dead letter and stale dispatch).
4. **The fee test states its figure (D-18).** In
   `tests/unit/packages/api/donate/guest-intake-handler.test.ts` the test
   "ignores a browser total…" read its expected fee back from
   `quoteGiftProcessingFee`, so a wrong rate or rounding moved the
   expectation with it. It now expects 330 cents for a $100 card gift with
   cover, the figure
   [ADR-0118](../../../docs/adr/0118-gift-processing-fee-policy-lives-in-core.md)
   states ($103.30 charged), and also sends `feeCoverCents` and
   `coverAmountCents`, which must not reach the command.
5. **The retired snapshot route is checked as a request (D-18).** In
   `tests/unit/acceptance/issue-2681/wp8b-3-p8a-snapshot-retirement.realstack.acceptance.test.ts`
   the assertion that one route file is absent stayed true when the route
   came back under another folder name, a route group, a catch-all, or a
   rewrite in `apps/admin/next.config.ts`. A signed-in staff request for the retired URL goes the way the admin app
   handles it: the redirects of the built admin config, the real admin proxy
   (`apps/admin/proxy.ts`, only Supabase's answer to the session check
   doubled), the config's rewrites, and Next's own route normalization,
   sorting and matching over every page and route handler under
   `apps/admin/app`. It must be answered 404. The live receipt PDF handler
   and the contribution detail handler beside it are reached the same way,
   so the router sees the real tree and the real session path. No Next
   server is started: Next's testing helpers
   (`next/experimental/testing/server`) evaluate the config's redirects and
   rewrites. The December 2026 test review removed the redundant checks for old filenames and export names. The request still exercises the entire route tree.
6. **The sweep's seven days and Clear's 24 hours are shown on the real stack
   (D-18).** The tests "last list C4" and "bot round B6" in
   `tests/unit/acceptance/issue-2681/repeat-gift.static.acceptance.test.ts`
   read migration text, so a wrong definition in the database leaves them
   green. They stay unchanged, and `wp8a-recording-states` adds two describe
   blocks beside them. The first uses two sessions: the real sweep holds its
   locks on this login's unpaid gift begun seven days and an hour ago while
   Continue begins a gift without waiting; a matching gift begun 25 hours, or
   24 hours and a minute, ago and paid a minute ago, with its request and
   intake rows held by another writer, neither makes Continue wait nor
   answers `repeat_check_stale`; and the same gift begun 23 hours, or 24
   hours less a minute, ago does both. The second puts each cutoff a minute
   either side, with the database's own clock: the sweep answers `not_due`
   at seven days less a minute and `abandoned` at seven days and a minute;
   the repeat check finds the paid match at 24 hours less a minute and is
   clear at 24 hours and a minute; Continue answers `repeat_check_stale` and
   `created` at the same two points. A sweep cutoff of six days and twelve
   hours, or a repeat window of 24 hours and thirty minutes in the check or
   in any of Continue's three reads, fails at least one of these cases.
   Before, only `repeat-gift.realstack` "addendum B1" saw a lock query lose
   its bound, and no test saw the stale-payment read lose it or the bound
   move. The new cases run in the `migrate-program-2680-2689` job of
   `.github/workflows/ci-integration.yml`.

## What stays

The SQL, the route code and the other frozen tests are unchanged. Every
static pin of `repeat-gift.static` (R1, R5, R10, R11, C4 and B6) stays.
