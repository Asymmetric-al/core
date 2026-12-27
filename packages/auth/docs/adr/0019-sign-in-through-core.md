# 0019. Sign-in, the session read and password changes go through Core's routes, with limits per account and per address

**Status:** Recorded on 2026-11-28 with N4, pull request 1, of the Core CRM,
CMS and database foundation program (AL-2671; `adopt-tenant-owned-domains`
tasks 6.1 and 6.2), and brought to the rule as built by its fix round.
Amended on 2026-12-05 (decision 3: an attempt in flight is counted apart from
a refused one, so no clear forgets it; review of pull request 2875). It
describes the code as it is and ratifies no product intent. Accepted platform
intent is in [`docs/adr/`](../../../../docs/adr/README.md).

## Context

Before this record, the browser sent a password to Supabase Auth itself in
three places: the login form, the current-password check of the donor and
missionary settings, and the recovery screen's save. The client session read
its user from Supabase Auth in the browser. Supabase Auth's own limits counted
by the caller's address and could not tell one person from another, and its
messages reached the screen: an unconfirmed address read differently from a
wrong password. Mission Control had no place for a staff person to change their
own password.

## Decisions

1. **Core's routes call the provider; the browser does not.** Each app mounts
   three handlers from `packages/api/src/auth`: `POST /api/auth/sign-in`,
   `GET /api/auth/session` and `POST /api/auth/password`. The login form
   (`LoginScreen`), the change-password form, the recovery screen's save and
   `loadClientAuthState` call them through `ownApiFetch`. The server client sets
   the session cookie as it did before. The browser's data client and its
   token refresh stay (N6 moves the data path). Registration and the recovery
   request still call the provider from the browser until N4's second pull
   request.

2. **One answer for every refused sign-in.** A wrong password, an unknown
   address, an unconfirmed address, an address with a letter outside ASCII and a
   limited attempt answer `401` with the same body (`SIGN_IN_REFUSED`). No
   provider text reaches a person. A provider that cannot be reached answers
   `503` (`SIGN_IN_UNAVAILABLE`). A password is never written to a log, an error
   body, a URL or a row. The staff app marks the browser for Web Studio's
   clipboard only on a success, so the three apps' refusals are identical.

3. **Limits per account and per address, in Postgres, reserved before the
   provider is asked.** Each row of `private.sign_in_windows` keeps two counts:
   the attempts refused (`hits`) and the attempts still with the provider
   (`in_flight`). `public.reserve_sign_in_attempt` adds the attempt in flight
   to both rows in one statement, under the rows' own locks, and refuses past
   10 for the account or 30 for the address in a fixed fifteen-minute window,
   counting refused and in flight together; a refused attempt takes no
   reservation, so a burst of parallel guesses never sends more than the limit
   to the provider. The reservation answers the window it was taken in, and
   `public.settle_sign_in_attempt` names that window and changes no other,
   however late it comes. Every reservation is settled by the provider's
   answer: a refused password (any refusal that is not the provider's own
   failure) moves it from in flight to refused, in both rows (and so does a
   current-password check the provider answers for someone other than the
   signed-in person); a success takes
   it out of flight and clears what the account had refused in that window,
   and nothing in flight; an answer that was the provider's own failure (a 429
   or 5xx, or no answer the route could read) takes it out of flight. A
   password saved through recovery clears the account's refused count in the
   current window (`clear_sign_in_account`) and leaves the attempts in flight
   counted. So a guess in flight when the owner signs in or recovers still
   counts while it waits, and counts as refused when it is refused; a lone
   success leaves zero. Every function that holds both rows takes the
   account's first, and the trim skips a row another call holds, so no two
   calls wait on each other. An attempt whose answer never arrives (the server
   died before it settled, or its settlement could not reach the database)
   stays in flight until its window ends, and no clear forgets it; a
   settlement that fails is logged as `sign_in_release_failed`. Recovery never
   consults the limits. The adapter is
   `packages/api/src/identity/sign-in-limits.ts`; the functions are
   `SECURITY DEFINER`, owned by `postgres`, for `service_role` only, and share
   one body, `private.sign_in_reserve`, which no API role may execute. What
   the table keeps and for how long is in
   [`docs/security/sign-in-limits.md`](../../../../docs/security/sign-in-limits.md).

   **Until 2026-12-05** the table kept one count, and a refused password
   made no call: its reservation was its count. A success
   (`release_sign_in_attempt(…, cleared => true)`) and a recovery set that one
   count to zero, so guesses in flight at that moment were forgotten and
   counted for nothing when they were refused (review of pull request 2875).
   The build before the migration that split the count still calls `take_sign_in_attempt`, `release_sign_in_attempt` and
   `clear_sign_in_account` between the migration and the deploy and during an
   app-only revert: they keep their signatures, read and write `hits` as
   before, and its take refuses on both counts. In a window in which no
   attempt of this build is in flight, every answer of those calls is the one
   it gave before. Before the deploy no attempt of this build exists. While
   both builds serve (the deploy's switch), and right after an app-only revert
   in the middle of a window, an attempt this build left in flight counts
   against the older take and survives the older clears until that window
   ends: stricter for at most fifteen minutes, never looser. The older build's
   attempts count as refused from the start.

   **A lever that stays until N6.** A stranger who knows an account's address
   can keep its password sign-in refused for as long as they keep at it: ten
   wrong passwords in each window, and the owner's correct password then gets
   the same `401`. That is what an account limit means (invariant 3); a success
   and a recovery clear the refused count, and recovery always gets the owner
   in. The
   remedy that removes it, exempting a browser that has signed in to that
   account before from the account count by a signed cookie, belongs to the
   package that owns the session cookies (N6).

4. **What "same account" and "same address" mean.** The account key is the
   address trimmed and case-folded (`signInAccountKey`, made by the auth
   handlers; the identity adapter only carries keys). Only an ASCII address
   reaches it: the installed provider folds a dotted capital `İ` onto an ASCII
   login, which JavaScript's case-folding does not, so a non-ASCII spelling would
   have had its own count; it is refused as an unknown address instead, and no
   login is lost, since the provider refuses to create a non-ASCII address. The
   provider also stores addresses in lower case and accepts any ASCII
   capitalisation; a test against the local stack pins each. The client address
   is the first `x-forwarded-for` entry, which is the visitor's own only where
   the host platform overwrites that header; every spelling of one address
   gives one key (brackets, port and zone dropped, an IPv4-mapped address
   counted as the IPv4 address), an IPv6 client is counted by its /64, and an
   entry that is not an address answers `503`, before the limits. With the
   serve-under-paths switch on, a request the front rewrote to a dashboard
   carries the platform's address of the visitor in the front's signed stamp
   (ADR 0017, decision 3), and the limits on that dashboard read it only from
   there, never from `x-forwarded-for`, which is the front's own: a request
   there with no stamped visitor has no address key and is answered as
   unavailable. Only a request that reaches a dashboard directly at the
   operations address keeps the platform's `x-forwarded-for`. The donor app
   and off mode never read the stamp's header (N4 1b and its fix round).

5. **A new password needs the current one, or a recovery session, used once.**
   The password route checks the current password with a separate, cookie-free
   client under the same reservation, ends that check's own session at once,
   and only then changes the password on the person's session. Every session
   Core makes and ends (the check's, and recovery's below) is ended by a logout
   request carrying that session's own token, sent again if the provider does
   not confirm it; an answer that the session no longer exists counts as
   ended; after two failures the code is logged
   (`password_check_session_not_ended`, `recovery_session_not_revoked`,
   `recovery_fresh_session_not_ended`). The client's own sign-out is not used
   for this: it forgets the session before it reports the failure, so a second
   call would send nothing. A change signs the
   person out on their other devices: the provider ends every session but the
   one that made the change, and both forms say so. Without a current password
   the route saves only on a session whose `amr` shows recovery inside the
   recovery window, read from a token the provider verifies
   (`readRecoveryWindow`, `packages/auth`, beside `readPasswordRecovery`).
   That save ends the exception: the route signs in with the new password on a
   cookie-free client, puts that fresh session in the cookies, and only then
   ends the recovery session, so a second save needs the current password. If
   the fresh session cannot be made, the person stays signed in on the recovery
   session and the failure is logged as `recovery_session_not_replaced`; no step
   signs the person out before their next session is in place. The provider's
   own refusals answer in Core's words, each with the reason it has or a neutral
   one: a check the provider refuses for anything but the password reads that
   it could not be checked, a save refused for a missing session reads "Sign in
   again", and a save counts as done only when the provider's answer names the
   person (N4 1b). An outcome that is unknown is never
   called a failure, and a failure is never called unknown: once the request to
   save has gone to the provider (the route watches its own request leave), any
   answer but a parsed success or a parsed refusal is `502
   PASSWORD_UNCONFIRMED`, and both forms say they could not confirm the change
   and what to try; a failure known before sending (a refusal, an unavailable
   provider, an answer from in front of the route) says the password was not
   changed. On the reset screen an ended recovery window, or a recovery
   session that ended before the save (signed out elsewhere, revoked), says the
   link has expired and offers a new one, since that person cannot sign in; the
   change-password form keeps "Sign in again". A provider that could not be
   reached to read the window is unavailable, not expired.
   `secure_password_change` stays off: a script holding
   today's readable session token can still change the password at the
   provider directly, which N6 closes.

6. **Mission Control has an account page for every staff role.**
   `/account` (outside the administration pages) holds the change-password
   form, and the profile menu links to it for every role.

7. **`next` lands on a page, on the same name.** `safeNextParam` checks every
   path a request for it could finally be served at: the raw and once-decoded
   path, with a tenant or sub-role prefix, a dashboard base path and a subtree
   an app forwards on the same host (the staff app's `/mc/*` to `/*`) taken off,
   in any letter case. It refuses the sign-in, register, recovery and callback
   pages and any API path (`/api`, Web Studio's `/web-studio/api` and the
   assistant's `/eve/v1`) in any of those forms, and drops any fragment. A test
   reads the three apps' own forwarding tables and fails when a subtree forward
   is not known to the check; the exact aliases, which land on ordinary pages,
   are named in it as reviewed. A
   doorway is exactly `/invite/<selector>`, returned in its canonical spelling
   without query or fragment; anything else under `/invite` is refused. With the
   switch on, the donor app also refuses a path that still holds a percent sign,
   a tab or a line break after one decoding. The callback lands at a safe `next`
   when the class it picks is the app's own; otherwise the class home wins.

8. **The operations address answers the sign-in and session routes.**
   `admitOperationsSignIn` passes `POST /api/auth/sign-in` through the mutation
   admission and `GET`/`HEAD /api/auth/session`, each with its `x-asym-*`
   headers stripped. The password route stays refused there.

9. **A failed session read leaves the page unavailable.** A network error,
   unreadable JSON or a non-success response other than `401` settles the
   affected subscription with no user or profile and `readFailed` set. A
   scope refusal takes precedence and does not offer a retry. A failed read
   alone leaves the query cache and browser storage intact.

   Mission Control's shell is the exception. The server already gave it the
   person, role and capabilities it rendered the page for, and a read that
   failed says nothing about who is signed in, so the shell keeps them
   (`keepStateWhenUnread`). A `401`, a `403`, a scope refusal, "nobody is
   signed in" and another person still empty it. The shell reads the session
   again only when the browser's session changes. Until then the page's
   assignment check and every server route decide access, as they do after a
   read that succeeded (AL-2671, FR-172).

   `retryClientAuthState` retries only open subscriptions whose last read
   failed. A pending read, a settled refusal and an authenticated subscription
   stay out of the retry. This keeps another page's unsaved edits in the
   document's retained draft store through a continuing outage. A retry that
   confirms sign-out, a scope refusal, a different user, or a changed or
   missing requested profile retires conflicting owners. A changed browser
   session signal still invalidates an old answer and the document's scope
   guards still apply.

   The failed subscriptions share one session request per retry. It asks
   for a profile if any of them needs one. User-only subscribers still
   receive no profile. A confirmed sign-out or refusal ends older pending
   reads too. When a retry overlaps another read, an older, contradictory
   response cannot replace a newer identity or clear its cache. Tasks
   keeps Add task and Refresh disabled until the initial session resolves.
   The task list itself can still load while the user drafts a task.

   Partners, Tasks, Analytics and the giving page offer Try again on a failed
   read. When the session route returns a user with `profile: null`, including
   when its profile query failed, the pages show their unavailable notice
   without a retry. The route deliberately gives both cases the same answer
   (AL-3338, UI-010).

## Consequences

- Until N4's second pull request, the provider's own limits see the server's
  addresses for sign-in. Turning on the forwarded-address Auth setting is an
  owner's step.
- The browser's data client still holds a readable session token (N6).
- Tests: the handlers' unit tests, the limiter's real-stack suite (bursts of 2
  and 20 sessions included, and since 2026-12-05 guesses in flight across a
  success, a recovery and two bursts), a suite against the installed provider on the local
  stack, and the auth-mail journeys (`auth-sign-in-through-core.spec.ts`,
  `auth-password-recovery.spec.ts`).
