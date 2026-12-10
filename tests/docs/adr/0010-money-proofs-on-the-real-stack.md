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
code, and the replaced frozen assertions were shown to stay green under those
wrong versions. The pull request text holds the probe table.

## Decisions

1. **The direct refund commands carry their own guards (plan 1145 to 1147,
   1152).**
   `tests/unit/acceptance/issue-2681/wp8c2-direct-refund-guards.realstack.acceptance.test.ts`
   calls `public.request_gift_refund` and `public.apply_posted_gift_item`
   (`refund`) as the signed-in API role with real staff assignments, never as
   a superuser. A finance member without `contributions.run_refunds` is
   refused `42501` under `no_approval_required` with nothing reserved, queued
   or itemized; an administrator under the default policy and under
   `separation_of_duties` gets `approval_required` with nothing reserved; an
   open dispute refuses both commands. Each case has a positive control on
   the same gift. The local reconciliation check reports its findings while
   a digest of every money row of the organization, with each row's `xmin`,
   stays the same inside the check's own transaction.
2. **A stored receipt does not change after a profile change (plan 1140).**
   `tests/unit/acceptance/issue-2681/wp8b-receipt-after-profile-change.realstack.acceptance.test.ts`
   runs the real receipt render job, the donor's own
   `update_donor_portal_profile` command and the donor receipt route. Two
   outside services are stand-ins: the PDF provider returns a PDF whose body
   is the template's HTML, so the stored bytes show the facts they were made
   from, and Storage is an in-memory bucket that writes the
   `storage.objects` row Storage writes, which `gift_receipt_file_finish`
   reads. The route and the job read through their own connections, so the
   fixture is committed; the file is aged so the claim takes it before any
   file another suite left pending.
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
   came back under another folder name, a route group or a catch-all. The
   test now resolves the retired URL against every page and route handler
   under `apps/admin/app` with Next's own route normalization, sorting and
   matching, and expects no match, so Next answers 404 and no handler runs;
   a live sibling URL and a catch-all resolve, so the resolver sees the real
   tree. The export and file-absence checks in the same test, and the test
   after it, are unchanged.
6. **Clear's 24-hour bound is shown with two sessions (D-18).** The tests
   "last list C4" and "bot round B6" in
   `tests/unit/acceptance/issue-2681/repeat-gift.static.acceptance.test.ts`
   read migration text, so a wrong definition in the database left them
   green. They are deleted and replaced by the second describe block of
   `wp8a-recording-states`: the real sweep holds its locks on this login's
   unpaid gift begun seven days and an hour ago while Continue begins a gift
   without waiting; a matching gift begun 25 hours ago and paid a minute ago,
   with its request and intake rows held by another writer, neither makes
   Continue wait nor answers `repeat_check_stale`; and the same gift begun 23
   hours ago does both. Before, only `repeat-gift.realstack` "addendum B1"
   saw a lock query lose its bound, and no test saw the stale-payment read
   lose it or the bound widen to reach the sweep's rows. The new cases run in
   the `migrate-program-2680-2689` job of
   `.github/workflows/ci-integration.yml`.

## What stays

The SQL, the route code and the other frozen tests are unchanged. The other
static pins of `repeat-gift.static` (R1, R5, R10, R11) stay.
