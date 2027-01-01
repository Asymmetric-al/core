# 0025. A donor login is known by its mailbox

**Status:** Recorded on 2026-12-29 with AL-2671 FR-59 and FR-87. It describes
the code as it is and ratifies no product intent. Accepted platform intent is in
[`docs/adr/`](../../../../docs/adr/README.md).

**Accepted records this code implements:** ADR-0214 as amended on 2026-12-28.

## Context

With `DONOR_ACCOUNT_ZONE` set, a new donor account has a login of its own at the
auth server, one per organization and email address. The auth server knows it by
a generated address on `donor-login.invalid`, which receives no mail. Code that
takes the address of the signed-in user for the person's own would show it, mail
to it or compare it with a giving record.

## Decisions

1. **One reader.** `loginMailbox(client, user)` in `login-mailbox.ts` answers the
   person's email address. For every other login it is the provider's address and
   costs no call. For a donor login it asks `own_login_mailbox`, which takes no
   argument and answers for the caller alone.

2. **No mailbox, no request.** When that read fails, the request fails like any
   other session that cannot be read. The generated address never stands in.

3. **The list of readers is closed.** `provider-address-readers.test.ts` names
   every file that asks the auth server for a user and handles an email address.
   A new one fails until it goes through `loginMailbox` or is listed with a
   reason.

4. **The provider gets the login's address, everybody else the mailbox.**
   `providerAddressOf` is for handing the address back to the auth server, such
   as a check of the current password.

5. **No name of Core in the cookies there.** On an organization's own address,
   `account-cookies.ts` gives each cookie of the sign-in pages and of the website
   hand-off a plain name, reads it back under that name, and leaves out the two
   that belong to Web Studio. `ownCookieRoute` does it once for each route.

   | Elsewhere                | On an organization's own address |
   | ------------------------ | -------------------------------- |
   | `asym_doorway_csrf`      | `doorway-csrf`                   |
   | `asym_landing`           | `doorway-landing`                |
   | `asym-entry-site`        | `entry-site`                     |
   | `asym-entry-gift`        | `entry-gift`                     |
   | `asym-session`           | `session-mark`                   |
   | `asym_clipboard_reset`   | not set                          |
   | `asym_web_studio_tenant` | not set                          |

6. **The session's mark has its name from the host.** `sessionCookiePolicy`
   knows the host and the zone, so the proxy, the pages and the routes agree
   without the trusted header. The browser does not know the zone: it uses the
   plain name as soon as a cookie with that name, or with the name of its end
   mark, is present.

7. **The database knows which logins belong to one person.** Staff who give have
   a staff login and a donor login. `private.person_logins` answers them all. A
   move connects two logins, and so does the same confirmed mailbox. When an
   address changes, `private.keep_known_logins` stores the connection first. When
   a staff login leaves an address that a donor account still uses, that address
   connects nobody new: the organization can give it to someone else. An account
   the same person opens there later stays unconnected. That is the safer error,
   because joining two people would show one person's name for the other. It
   serves to protect a person's name and to keep people out of their own case,
   claim or access. It gives no login access to another, and no page shows it. A
   test lists the functions that read the record of one login only.

## Consequences

Nothing changes while the variable is unset. The names on every other address
stay, so nobody who is signed in there is signed out.

## Evidence

`login-mailbox.test.ts`, `donor-login-mailbox-readers.test.ts`,
`separate-donor-logins.test.ts`, `provider-address-readers.test.ts`,
`own-address-cookies.test.ts` and `own-address-document.test.ts` in
`tests/unit/auth`; `donor-account-move.realstack.acceptance.test.ts` in
`tests/unit/acceptance/issue-2671`; `session-cookie.test.ts` in `tests/unit/packages/database`.
