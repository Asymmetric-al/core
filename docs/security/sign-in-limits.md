# Sign-in limits: what is kept, and for how long

`private.sign_in_windows` (`supabase/migrations/20261127100000_n4_sign_in_limits.sql`,
AL-2671 N4) holds the counts behind Core's sign-in limits: 10 attempts per
account and 30 per client address, refused or still with the provider, in fixed
fifteen-minute windows. Row security is enabled and forced, and no API role
holds a privilege; only the `SECURITY DEFINER` functions listed in
[`function-execute-grants.md`](function-execute-grants.md) and its
[fragments](function-execute-grants/) touch it, for `service_role`.

## What a row holds

A row holds a kind (`account` or `address`), an unsalted SHA-256 digest of its
key, the start of its window, and two counts: the attempts refused (`hits`) and
the attempts still with the provider (`in_flight`). It holds no address, no
client address, no organization and no login.

- **Refused and in flight are kept apart** (review of pull request 2875). An
  attempt is reserved in flight before the provider is asked; the provider's
  answer settles it: a refused password moves it to refused, a success or the
  provider's own failure takes it out. A success clears what the account had
  refused in that window, and a password saved through recovery clears what it
  had refused in the current window; neither forgets an attempt in flight, which
  still counts while it waits and counts as refused when it is refused. A lone
  success leaves zero. The limits count both together.
- **An answer that never arrives** (the server died before it settled the
  attempt, or the settlement could not reach the database) leaves the attempt
  in flight: it counts until its window ends, and no clear forgets it.
- **The older build** (between a release's Migrate step and its deploy, and
  during an app-only revert) calls the three functions it called before. Its
  attempts count as refused from the start, since it reports no refusal, and
  every clear forgets them as before. In a window in which no attempt of this
  build is in flight, its counts and answers are the ones it gave before the
  split. Right after an app-only revert in the middle of a window, an attempt
  this build left in flight counts against it and survives its clears until
  that window ends: stricter, never looser.

- **The account key** is the typed sign-in address, trimmed and case-folded.
  Only ASCII addresses reach the limits: any other is refused as an unknown
  address first.
- **The address key** is the first `x-forwarded-for` entry, which is the
  visitor's own only where the host platform overwrites that header (Vercel
  does). With the serve-under-paths switch on, a dashboard behind the front
  reads it instead from the front's signed stamp (`x-asym-front-visitor`),
  never from its own `x-forwarded-for`, which names the front: a request there
  that carries no stamped visitor has no address key and is answered as
  unavailable. Only a request that reaches a dashboard directly at the
  operations address keeps the platform's `x-forwarded-for`. Every spelling of one address gives one key: brackets, a port and an
  IPv6 zone are dropped, and an IPv4-mapped IPv6 address, dotted or in hex, is
  counted as the IPv4 address. An IPv6 client is counted by its /64, so two
  clients share a key only by sharing an IPv4 address or an IPv6 /64. An entry
  that is not an address is no key: the sign-in and password routes answer it
  as unavailable (`503`) and call neither the limits nor the provider.

**The provider's own limit.** Supabase Auth also limits password sign-ins by the client address it sees. Core's server makes those calls, so until the forwarded-address Auth setting (`security_sb_forwarded_for_enabled`) is on and Core forwards the visitor's address, the provider counts every sign-in through Core as one client, Core's server, and its limit can refuse everyone at once ([ADR 0019](../../packages/auth/docs/adr/0019-sign-in-through-core.md), Consequences). Turning the setting on is an owner's step in each hosted project.

**What a digest is worth.** An unsalted digest hides a key only from a casual
reader. There are about four billion IPv4 addresses, so a digest of one can be
reversed by trying them all in minutes; a digest of a sign-in address can be
confirmed by anyone who guesses the address. Treat the table as holding the
addresses themselves, for as long as a row lives.

## How long a row lives

A row lives for its window and the window after it. An attempt takes its window
from the start of its database call and may count a moment after that window
has ended, so the trim and the attempts remove only rows whose window ended at
least fifteen minutes ago. Every half-hourly tick of the dispatch recovery
scan (`packages/api/src/workflows/functions/dispatch-recovery-scan.ts`) attempts
`public.trim_sign_in_windows()` in its existing step, whatever the scan itself
did, and every sign-in attempt removes up to 200 such rows as it passes. So a
row outlives its window by at most about forty-five minutes **when the next
tick's trim runs**, whether or not anyone signs in again.

That bound holds only for a tick whose trim ran. A trim that fails is logged as
`sign_in_windows_trim_failed` and does not fail the scan; a trim also skips a row
that a sign-in call holds at that moment. A row left either way is removed by the
next tick whose trim runs, or by the next sign-in attempt. If neither comes (the
scheduler not running, or the trim failing on every tick, with no sign-ins), the
row stays until one does.

**Link issuance.** Core also limits the protected links it issues (N4 2a): 3 per
account and 10 per client address in a fifteen-minute window
(`public.take_link_issuance`, `private.link_issuance_windows`, keys stored as
SHA-256 digests). An issuance over the limit is dropped silently: the answer to
the person is the same for every address. Its rows have no scheduled trim: only a
later issuance removes them, up to 200 rows whose window ended at least fifteen
minutes ago, so a row stays until an issuance comes, however long that takes.
The sign-in limits never block recovery. One issuance at a time holds a
login's lease
(`public.take_link_issuance_lease`, `private.link_issuance_leases`, at most
two minutes), because the provider keeps one recovery token per login: a
second request while it is held is dropped the same silent way. Just before
sending, the holder stretches its lease to at most five minutes
(`public.extend_link_issuance_lease`, N4 2b; from N4 2c it reads the clock
only after it holds the lease's row), so a send that retries still ends
inside it; a lease lost by then sends nothing. Registration (N4 2b) and the
change of sign-in e-mail (N4 2c, keyed on the login's current address) share
these limits and the lease with recovery; a mailed invitation takes the lease
but not the windows, since staff issue it. With the
provider's secret key set, the provider's sign-in and link
calls carry the visitor's address (`Sb-Forwarded-For`), from the address the
limits key on.
