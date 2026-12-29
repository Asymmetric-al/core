# 0020. Recovery, registration and invitation links go through one protected-action doorway on the organization's name, from its own sender

**Status:** Recorded on 2026-11-29 with N4, pull request 2a, of the Core CRM,
CMS and database foundation program (AL-2671; `adopt-tenant-owned-domains`
tasks 6.1 and 6.2), and amended on 2026-11-30 with pull request 2b
(registration and invitations; ruling D4) and pull request 2c (change of
e-mail, ruling D3; issue 2877 items 31 to 53), and amended on 2026-12-04 with
N5 part 2, pull request 1 (AL-2671; tasks 7.3(a) and 7.3(d)): see "Amendment
of 2026-12-04" below, which replaces decisions 1 to 3 where they differ; and
amended on 2026-12-05 (review of pull request 2993): see "Amendment of
2026-12-05" below, which adds to decision 3. It
describes the code as it is
and ratifies no product intent. Accepted platform intent is in
[`docs/adr/`](../../../../docs/adr/README.md); this record carries out
[ADR 0025](../../../../docs/adr/0025-producer-owned-protected-actions.md) and
the outbound-communications contract's protected-action clause as amended on
2026-11-29 (`openspec/contracts/outbound-communications.md#contract-78d554f2502880083119`).

## Context

Before this record, password recovery used the provider's own mail and its
callback page on every surface. A mail scanner that opened the provider's link
could use it up, the link came from the provider's address, and the provider
counted every request by the address of Core's server. With the
serve-under-paths switch on, recovery, registration and invitations now run
on the organization's own name and sender. With the switch off nothing a
person meets changes: the provider's mail, the browser's sign-up,
`/invite/<selector>`, `/auth/callback` and `/forgot-password/callback` stay.

## Decisions

1. **One doorway.** `packages/api/src/auth/doorway.ts` serves
   `<surface base>/auth/link/<selector>` on all three apps. Its `GET` and
   `HEAD` answer the same page for any selector and read nothing; the page has
   one nonce'd style and one nonce'd script, the contract's exact policy and
   cache headers, and a form the person must press. The script only reads the
   verifier from the fragment (`#v1.<verifier>`), removes the fragment from
   history and puts the verifier in the form. The `POST` is accepted only from
   the same origin: its `Origin` is the name's origin, or `null` (what a
   browser sends from a `no-referrer` page) together with
   `Sec-Fetch-Site: same-origin`, and any other `Sec-Fetch-Site` is refused.
   It also needs a form-encoded body and the CSRF token of a cookie set by the
   `GET`. It is served only with the switch on and a verified name. On the
   donor app the proxy forwards the name's generation to the doorway and to
   the recovery, registration and change-of-e-mail requests alone
   (`carriesNameGeneration` in
   `apps/donor/lib/route-policy.ts`); every other donor path still carries
   the organization alone, so the portal's own requests keep the scope rules
   they have. Every call the doorway makes names its own route's selector and
   surface, so a link or a landing answers only on the route it was issued
   for.

2. **What is stored.** `public.protected_action_links` keeps, per link, the
   organization, the verified name's host and generation, the surface, the
   kind, the recipient login and address, the login's epoch at issuance, a
   random selector, a versioned SHA-256 digest of the verifier, and the
   provider's token sealed with AES-256-GCM under a key derived from the
   verifier (`link-seal.ts`). Every seal binds the link's organization, name
   generation, surface, kind and selector as associated data, so sealed bytes
   open under no other link. The verifier, the token and the landing id are
   never stored: after the verifier is redeemed the token is sealed again under
   a random landing id the server mints at that redemption (never an id the
   browser already held), whose digest alone is stored and which the landing
   cookie carries (`Secure`, `HttpOnly`, host-only, `SameSite=Lax`, the exact
   doorway path, no longer than the landing). A landing answers only together
   with its link's selector and surface. So the table and every server secret
   together open no token.

3. **What ends a link.** The link answers only on its own name's current
   generation, while that name is its organization's home and admits the
   link's surface as the verified-name lookup does (active; for staff, ready
   or active), and while at least a second of it is left (30 minutes; an
   invitation's up to seven days and never past its invitation; the landing at
   most 15 minutes, never past the link). A newer link of the same kind for the
   same address replaces it. A change of the login's password advances the
   login's epoch (`private.login_link_epochs`), which ends every link and
   landing issued before it; a save whose advance fails twice reads as
   unconfirmed, never as done. A registration link ends once its login is
   confirmed by any route, at the press, the seal, and the read and opening of
   a landing that does not yet hold the verified session. The one exception
   is the reserved signup attempt described below. It applies only to the
   same live landing while the login has no password. A landing holding a
   verified session can still be tried again. A confirmation needs a sealed landing. The
   issuance lease is extended only after its row is locked, by the clock read
   then. Every refusal reads the same page. Every call
   reads the clock after it holds the link's row, compares verifier digests in
   constant time, and a press redeems the link and stores its landing seal in
   one statement (`public.press_protected_link`), so a failure between the two
   never spends a link.

4. **Recovery at the landing step.** Pressing the link proves the mailbox; the
   password is typed only at the landing step (ruling D4). Saving it unseals
   the token and redeems it with the provider; the session the provider
   verifies is kept sealed under the landing
   (`public.stash_protected_landing_session`) and held only on the server, never
   written to the browser, so a refusal or an outage leaves no session there
   and the same landing can be tried again without the spent token; a stash the
   records refuse stops the step at once. The password is saved through that
   session first; only then is the landing confirmed and used, the epoch
   advanced, the verified session ended, and the person signed in afresh on the
   surface they asked from, which marks the shared origin's session change as
   every sign-in does. A password the provider refuses is asked for again with
   its true reason; an outage reads as an outage and keeps the landing. A
   stash that fails is tried three times, and again before any answer that
   asks the person to try again, so a refused or unsaved password can be tried
   again in the same landing. After the save, a refusal (the landing's
   confirmation refused, or a `409` or `410` from the step after it) clears the
   landing cookie and advances the epoch, and a landing the records refuse
   ends the verified session. An outage of the step after the save (a `503`)
   keeps the landing and advances nothing, so the person can try again; until
   they do, each earlier link of the login stays bounded by its own expiry,
   and the landing by its own. The step answers `503`, keeps the landing and
   ends no session while it cannot end the login's earlier links: the advance
   is tried three times whenever the landing could not be used. A saved
   password whose fresh sign-in fails sends the person to sign in, saying the
   password is saved. The value that replaces an earlier password is 64
   characters holding a lower-case and an upper-case letter, a digit and one of
   the provider's symbols, so no rule set the provider can be given refuses
   it.

5. **Asking for a link.** `POST <surface base>/api/auth/recovery` answers
   known, unknown and unconfirmed addresses with one body and status, decided
   before any work that depends on the address; the issuance runs after the
   answer. Nothing is issued or sent when the organization has no connected,
   domain-authenticated sender with a key and an address, and the answer then
   says so in one sentence for every address. A hard-suppressed address
   (bounce, spam, manual) is sent nothing. A link goes only to an active,
   unrevoked member of the name's organization who is not a platform
   operator, checked before any provider call and again when the link is
   stored; anyone else gets the same answer and nothing else. Core limits
   issuance to 3 links per account and 10 per client address in fifteen
   minutes, and lets one issuance at a time hold a login, because the provider
   keeps one recovery token per login. A request without a client address is
   answered as unavailable. The link's origin is the stored name's host, never
   the request's.

6. **The provider's secret key.** `packages/api/src/auth/auth-links.ts` is the
   only module that reads `SUPABASE_SECRET_KEY` (ruling D-266-Q2). It builds no
   client and exports only its calls: generate a token of a kind (recovery, or
   sign-up with a random password no one keeps), redeem a token, a fetch that
   forwards the visitor's address on the provider's Auth calls, set a
   login's address (`setLoginAddress`, the one address update of ruling D3),
   and read whether one login still awaits its confirmation
   (`loginAwaitsConfirmation`, decision 9).
   Sign-in, the current-password check, recovery, registration, invitations
   and the change of e-mail use them; no other module names the key.

7. **A later producer.** A producer adds its kind, its landing step and its
   action to `doorway-producers.ts`; it gets no route, page or token system of
   its own (`tests/unit/auth/doorway.test.ts`, the claim-shaped producer).
   Recovery, registration and the new person's invitation share one password
   landing step (`doorway-password.ts`).

8. **Registration (ruling D4).** Nothing typed before a link is pressed is
   applied to a login. On the donor surface only, `POST /api/auth/registration`
   takes the address alone and answers a new, unconfirmed, confirmed,
   suppressed or limited address with one body and status before any work
   that depends on it; it shares recovery's limits, lease, suppressions and
   ready sender (`link-request.ts`). A link goes only to an address with no
   login or one still awaiting confirmation, checked before the provider is
   asked and again when the link is stored; the provider's sign-up token is
   made with a random password no one keeps, and a confirmed address gets no
   token and no mail. Pressing the link proves the mailbox; the landing step
   asks for the password. It clears the unconfirmed login’s earlier password,
   makes a fresh sign-up token and redeems it to confirm the address.
   It saves the password typed there, ends
   every other session of the login, uses the landing and signs the person in.
   So a squatter's earlier password never works on a confirmed address, also
   when the step stops halfway or the typed password is refused, and a landing
   left unfinished before that confirms nothing.
   The register screen asks for the address alone with the switch on. It asks
   no names: a name typed before the press would be applied to the login, and
   the person's session cannot write the profile.
   Since AL-2671 FR-114 (28 December 2026) that one link also adds the giving
   history. The mail and the page name the organization and both purposes, and
   say neither that a record exists nor that none does. The name is the
   sender's, or else the organization's own; while neither can be read no mail
   goes out and the page offers to try again. The link records that its mail
   named both purposes. A link without that record finishes the account alone,
   and its page says only that. The server must accept the request to end
   other sessions before the landing proceeds. A refusal leaves the link
   available for another try and gives the browser no session. The page
   offers the password form again, including for a new invitee.
   After saving the password and ending those sessions, the step opens a
   claim as the new login, gets its token
   against the still open landing (`public.issue_account_claim_after_link`) and
   redeems it, so no second mail goes out. A record that can't be claimed
   changes nothing in the answer: the account is finished and the claim page
   takes over. A donor who came from a gift returns to it, with or without a
   record. If a writer holds a matching record and it still qualifies, the
   server keeps the link open and offers the password form again. It does the
   same when the claim service and landing confirmation are both unavailable.
   A retry requires the password chosen earlier and checks eligibility again.
   Withdrawing confirmation before the retry prevents the claim.

9. **Invitations.** With the switch on, inviting a member or a worker first
   needs the organization's ready sender and a home name ready for the invited
   surface (active for missionaries; ready or active for staff), checked before
   any row is written (ruling Q1). It then mails the invitation from that sender
   as an `invitation` doorway link on that home name, read from the stored home
   of the verified name's organization by the name's generation
   (`public.name_home_generation`). The link records the invitation it was
   issued for (`public.issue_invitation_link`, by the invitation's selector,
   address and role in that organization); its admission, the retry after an
   acceptance and its expiry read that one invitation
   (`private.bound_invitation_admits_link`), and the older issuance call no
   longer issues invitation links. Staff get no link, only whether it was
   mailed. Every step of the link, from the press to the confirmation, refuses
   it once its invitation is revoked or lapsed, before any provider call, unless
   its recipient accepted it after the link was issued. A link
   goes only to an address holding a live emailed invitation of the surface's
   role in the organization, to the login that address has; a new address gets
   an unconfirmed login whose token is dropped. The link seals the invitation's
   own selector and verifier, and lives up to seven days, ending with its
   invitation. At the landing step a login still awaiting confirmation types a
   password: the earlier password is replaced with one no one keeps, a fresh
   sign-up token is redeemed, the typed password is saved, the login's other
   sessions end, and only then is the
   invitation accepted as that login with the organization named
   (`accept_membership_invitation`, the accept route's own call) and the landing
   confirmed and used. A refused password or invitation grants nothing and
   leaves no session in the browser. When the step stops between confirming and
   using the landing, the same form can be sent again: a new person signs in
   with the password they chose, any other password is asked for again, and an
   existing login signed in there goes on to its home. Nothing is saved or
   accepted a second time, so a membership ended since stays ended. An opened
   landing is proof enough, because an invitation's landing is confirmed only
   after its acceptance. For an existing login, Continue binds the
   link only when that login is signed in, and the landing step then only asks
   it to accept; its password is never touched. A membership the login already
   holds is refused, not taken as an acceptance.

   The producer decides this in `admit`, between the press that reads the link
   and the press that binds it. A signed-out browser is answered `401` and
   asked to sign in, and a browser signed in to another account is answered
   `401` with "Sign out and continue"; both leave the link as it was issued,
   for the invited account to open later in any browser, and neither page names
   an account. When the session or the login's confirmation cannot be read, the
   answer is `503` and the link stays unbound. A login still awaiting
   confirmation has nothing to sign in with, so its Continue binds whoever is
   signed in. A browser that already holds the link's landing goes on with it
   and is not asked again: a new person's login is confirmed by its own landing
   step, and reading its confirmation a second time would refuse it.

   "Sign out and continue" is the doorway's own `POST` (`step=switch`), under
   the same origin and CSRF checks as every other step and never a `GET`. It
   ends this browser's session through the function behind
   `/api/auth/signout`, keeps a landing the browser holds, and answers `303` to
   the surface's sign-in page. When the sign-out fails it answers `503` with
   the button again and does not redirect. The link's secret is only in the
   mailed address, so the person opens the email again after signing in; it is
   put in no address, cookie or log. The donor app's account-claim link
   (`doorway-account-claim.ts`) follows the same rules, except that it is only
   ever sent to a confirmed login and so reads no confirmation.

   The invitation page on Core's own address, `/invite/<selector>`, offers the
   same way out (AL-2671 FR-136). A browser that names a session sees "Sign out
   and continue" there in place of the sign-in link, which only led back to the
   same page. The button ends the session as every sign-out does
   (`signOutClientSession`) and goes to the surface's sign-in page, with the
   invitation's selector in `next` and nothing else of it. The page's own watch
   may see the end of the session before the sign-out has answered; the reload
   it asks for then waits for that answer, as on every page
   ([0011](0011-document-scope-guards.md), decision 3). Another person's sign-in
   in the meantime reloads the invitation, as before. The secret stays in the
   address fragment, which the page has already taken out of the address: it is
   in no request, storage or log, so the person opens the full link again after
   signing in. The invitation is not read, bound or spent until Accept is
   pressed. Only the browser's own readable session signal decides which control
   is shown, so the page asks the server nothing for it; when Accept is answered
   `401`, the session that asked no longer counts and the sign-in link is back.

10. **Change of e-mail (ruling D3).** With the switch on, each surface's
    settings offer it, and `POST <surface base>/api/auth/email-change` takes the
    new address and the current password, checked by sign-in's own
    current-password check with its limits. A change is asked and confirmed
    only on a surface the person may sign in to: an active membership whose
    role is that surface's (staff, missionary or donor), in an active
    organization, and no platform operator. Anyone else signed in is answered as that surface answers any
    signed-in person it does not admit (403), before the password is checked,
    and nothing is issued. After the password check the answer, its timing and
    the mail to the current address are the same whatever the new address is:
    the login's own address (answered as accepted, with nothing issued or
    mailed), an address that already has a login, one hard-suppressed in the
    organization, or one that another login's live request in the organization
    names. Only the new address's own inbox differs: it gets a link, or nothing
    when it is suppressed or held. A suppressed or held address's link is
    issued ended, so that request never completes. The issuance runs after the
    answer. It needs the organization's ready sender (no platform fallback),
    sends nothing to a hard-suppressed address, and shares recovery's limits per
    login and per client address and its lease. Only a live request holds an
    address. One that has expired, whose epoch has ended, or whose login the
    surface no longer admits holds nothing; the issue retires such rows and any
    other login's link for the caller's own address. One request
    (`public.issue_address_change`, `private.login_address_changes`) advances
    the login's epoch, so every earlier link of the login ends, and issues two
    links for that login on its own surface name: `address_change_current` to
    its address and `address_change_new` to the new one. The route reads the
    login's epoch before its password check (`public.login_link_epoch`), and
    the issue compares it under the epoch lock: when a password change or a
    recovery completed in between, it issues, mails and advances nothing, and
    the answer is the same. Every command that
    takes a login's link rows and its epoch lock takes the rows first; the
    migration's header states the order. Each link is pressed, and pressed
    again, and confirmed only in a browser signed in as that login; a press
    made signed out, or signed in as anyone else, answers the sign-in page and
    spends nothing. A confirmed link lands and records its side
    (`public.record_address_change`); the second side, in either order, marks
    the request used in the same statement and answers the new address of that
    request alone. Only then does the one function in `address-change.ts` set
    the login's address through `setLoginAddress`, and finish the request
    (`public.finish_address_change`), which advances the epoch again. A provider
    failure leaves the request recorded and the landing kept: pressing Confirm
    again finishes it with the same request's address. A newer request, a
    password change or a recovery ends a pending or recorded request. When the
    new address already has a login, or the provider refuses it, nothing
    changes and the person reads one sentence. Once the provider has changed
    the address, the old address (the one the request's current link went to,
    whatever the session reads by then) gets one sentence from the
    organization's sender, with no link. Each attempt in which the provider
    changed the address sends it under one key for the request. A mail service
    that honours the key delivers it once. One that does not (the local stub,
    or a sender key changed between attempts) delivers it again. A send that
    fails after the change is logged and not retried.

    A test, issue 2852's gate (`tests/unit/auth/login-address-gate.test.ts`),
    is a tripwire for the ordinary spellings of a login's address update, not
    a proof that none exists. It reads each source file's syntax tree and fails
    when one of those spellings appears outside the one function or is reached
    by a route other than the doorway's. It does not see:
    - a module reached through `createRequire`, or a path with a query or hash suffix;
    - a table handle kept in a variable before its update;
    - a view or other relation over the users table;
    - a name looked up through `Reflect.get` or joined with `.concat`;
    - anything built while the program runs;
    - a signed-in person calling the provider's own update-user interface
      with their session, which needs neither key (issue 2877 item 54).

    What holds the rule is custody. The provider's secret key is read in one
    module (`auth-links.ts`, pinned by `tests/unit/auth/auth-links-custody.test.ts`),
    and the service-role clients are frozen to the reviewed allowlist
    (`docs/security/service-role-client-allowlist.json`), apart from
    `packages/database/supabase/admin.ts` and `packages/api/src/identity/*`,
    which that gate exempts and which call nothing on the provider's user
    interface. A reviewer of a
    change that touches a login's address looks for the classes above. With
    the switch off the settings keep the read-only address and their sentence.

## Amendment of 2026-12-04: links open only on Core's names

N5 part 2, pull request 1, moves every mailed link from the organization's
name to Core's own names. Decisions 1 to 3 change as follows; the rest stand.

1. **Host (decision 1).** The doorway, and the recovery, registration and
   change-of-e-mail requests, serve on Core's names only, in both positions of
   the serve-under-paths switch. An organization's name answers them `404`,
   `no-store`, before it reads anything. The doorway's surface is the serving
   app's (the proxy's role class), not the address prefix, so an unprefixed
   app with the switch off answers its own surface. The `POST` reads the
   stored link's organization, Core host and surface
   (`public.protected_link_origin`) and refuses a request on any other host or
   surface before it presses. `GET` and `HEAD` still read nothing. The donor
   proxy no longer forwards a name generation to any of these routes.

2. **Generation (decision 2).** `private.core_surface_hosts` maps each surface
   to the one Core name that serves it, independent of `site_domains`,
   `donor_portal_hosts` and every name generation; an operator inserts each
   environment's rows. `private.protected_link_host` reads only that mapping,
   and only for Core's link generation, 0, which every new link stores and
   seals as its generation. The organization is bound by a stored row, never
   by a name: the website hand-off's entry Site, the one live assignment of
   the address's person (recovery asked for on Core without an entry Site),
   the stored invitation, or the signed-in assignment (change of e-mail). A
   request header, query value or body field never selects it. Registration
   needs an entry Site. Recovery and registration answer every outcome with
   the same status and words, which direct the person to their
   organization's website; the organization's verified sender sends, or
   nothing is sent.

3. **What ends a link (decision 3).** "Its own name's current generation"
   becomes "Core's mapped host for its surface and Core's link generation": a
   link issued under an organization's name generation is no longer live. The
   rest of decision 3 (replacement, epoch, expiry, single use, constant-time
   digests, the one-statement press) is unchanged.

## Amendment of 2026-12-05: a link whose mail certainly did not go is ended

Every issuer stores the link record and only then asks the mail gateway.
Until this amendment, a record whose mail the gateway answered as not sent
stayed live until it expired, though nobody held its verifier: it kept its
sealed credential (an invitation's for up to seven days), and a new-address
link of a change of e-mail held that address, so another member's request for
it was issued ended and never mailed. No screen or count read it, and a newer
link of the same kind for the address replaced it as any other.

1. **What is certain.** The gateway's answer is certain that nothing went when
   the record is `suppressed` (the address became suppressed after the
   issuer's own check, or consent refused it at the claim), `not_sent` (no
   sender, an address that is not one mailbox) or `failed` (the provider
   refused the first attempt outright). A mail that is never asked for
   (the issuance lease lost or not stretched before the send) is certain too.
   Anything else may have gone and keeps the record: `sent`, `submitting`,
   `unknown`, `pending`, and a send that threw.
2. **The ending.** In the same request the issuer calls
   `public.end_unsent_protected_link` with the link's selector and verifier
   digest; the guard's `tenant_guard.end_unsent_protected_link` ends the link
   only while it waits to be pressed and only for the holder of its verifier,
   as an issuance ends the link it replaces (`replaced`, `ended_at`, no
   sealed credential). The invitation, recovery and registration issuers do
   so, and each side of a change of e-mail for its own mail. When the
   current address's mail certainly did not go, the request can never
   complete: the new address is not mailed and its link is ended too, the
   end the issuer already gives when it knows beforehand that the current
   address cannot be mailed. A new-address mail that did not go ends only
   the new link, as when the new address is known to be refused, since the
   current address's mail is also the owner's notice of the request. What the person
   or the staff member is told does not change; an ending that fails, or finds
   nothing live, is logged as `<kind>_link_not_ended`, and the record then
   ends at its expiry as before.

## Amendment of 2026-12-22: the screens say the route's words, and a registration keeps the gift it interrupted

1. **Words.** The registration and recovery screens show the message the route
   answers, which directs the person to their organization's website, and add
   only the address that was typed. Before this they showed words of their own,
   and they looked for error codes no route sends. Nothing on either screen
   depends on whether the address is registered. A donor registration page
   opened without an entry Site shows no form: it says that registration starts
   from the organization's website.

2. **The kept gift.** When registration is asked for from a sign-in that would
   have returned to Core's checkout, the "sent" answer also sets
   `asym-entry-gift`, an `HttpOnly` cookie on Core's donor name that lasts one
   hour. It holds only a checkout path that `safeNextParam` accepts and that
   names a fund or a missionary, rebuilt from the terms Core knows, and it is
   read back through the same check. The claim page then offers that gift as a
   guest gift on the entry Site's website, and a claim that links the account
   returns to it and ends the cookie. A new website hand-off ends it too.

3. **Not in the link.** Anyone may ask for a registration link for any address,
   so a gift carried in the mailed link would let a stranger choose what the
   recipient is asked to give. The cookie stays in the browser that asked; a
   link opened in another browser has no kept gift.

4. **The way back to the website.** The entry Site's return URL can be written
   by anyone who writes a hand-off link, so the claim page shows it only when
   `check_website_hand_off` answers that its host is an active website name of
   the same organization. Every website hand-off carries it, the claim link
   after a gift included: the plan (5.2) has the claim page offer the claim and
   a link to giving, with no exception for how the person arrived. A website
   whose name has a port, as local stacks have, has no address to carry.

## Amendment of 2026-12-28: Core checks the way back when the visitor follows the link

Point 4 above had the website put its home page in the link as the return URL.
That changes for the footer's and the not-found page's portal link and for the
claim link after a gift.

1. **The link names the website.** Such a link carries `home=<name>`, never a
   return address. Showing it asks nothing about pages, so these links add no
   availability check to the proxy's. The name is left out while public
   releases are off and for a name with a port.
2. **Core decides at the click.** `/auth/hand-off` checks that the name is an
   active website name of the entry Site's organization and that its home page
   is live. If both hold, the home page becomes the return URL. If not, or if
   Core cannot check, the visitor goes on without a way back, as before when
   the footer left it out. Publishing or withdrawing a home page therefore
   counts from the next click, also for a page that was already open.
3. **A return address is still refused aloud.** `return=` keeps its rule: an
   address Core refuses, or cannot check, shows Core's error page. When a link
   carries both, `home` is ignored.

## Consequences

The provider's own mail for public sign-up and recovery stays on until the
owner turns it off at switch-on. The hosted halves (each token kind, the
forwarded-address setting, the doorway's headers through the platform) are on
the coordinator's list.

Until 28 December 2026 an unconfirmed login's earlier password signed in
between the provider confirming the address at the landing step and the
password being replaced, and stayed when the step stopped there. The password
is now taken away before the address is confirmed, for a registration and for a
new person's invitation alike (AL-2671 FR-114). While that fails, or the
provider cannot make a new token or end the login's other sessions after the save, the step
answers `503`, keeps the landing and uses nothing. The names and the picture an
earlier unfinished sign-up entered go with its password, from the login's own
data and from its profile. `public.reset_unconfirmed_login` does it in one
transaction, under the lock of the login's row in `auth.users`, and changes
nothing once the address is confirmed, however late the call arrives. The
provider's API can't make a change depend on that, so this one function writes
`auth.users`; the password becomes the empty string the provider itself stores
for a login made without one. From before that call until the chosen password is
saved, the step holds the login (`public.reserve_login_finish`), for thirty
seconds at a time from the first moment. Another
submission for that login, from the registration or from an invitation, gets
the page again with "We’re still finishing your account. Try again in a
moment." and uses nothing.

Before Auth confirms the address, Core records which landing holds the
reservation. It can do this only for an unconfirmed login with no password.
If recording fails, the provider token stays unused. Only the latest attempt
for that login counts, even across organizations.

The server keeps the verified session on the landing before it saves a
password. If the database reply is lost, it can recognize its own write
by reading the same sealed session for the same person on that landing.
If no write succeeded, the person can still submit the original form, even
if the error page never arrived. Core sends no additional cookie, secret
or email. The only browser identifier remains the original random landing ID,
with the same host, path, expiry and terminal clearing rules (ADR-0025).

On that retry Core checks the original issuance, surface, organization,
host, epoch, address, expiry and any invitation again. Auth must have
confirmed that login during the recorded reservation and recorded a sign-in
since the attempt began. The login must still have no password. Under a
fresh reservation the server checks the same conditions again. It uses
Auth’s recovery token exchange internally for that existing login, checking
the recipient before and after verification. No recovery link is issued to
the browser or mailbox. The ordinary recovery route still requires active
membership. A different registration, an existing confirmed account and
an invitation for an existing login cannot use this path.

Once a session is stored, the attempt can no longer be used. The ordinary
password, sign-out, claim and invitation checks still run. The claim uses
the same one-time link and only while its landing is open (ADR-0215).

If Auth refuses a password, the person can choose another. If its answer
is lost, the reservation lasts until it expires. On the next attempt the
database waits for any earlier write on the login and tells the server
whether the confirmed login has a password. The server receives no password
or hash from the database. Changes to the login’s name or update time have
no bearing on that answer.

If no password was saved, the person can still choose one. Otherwise the
form verifies the chosen password with Auth, whether the landing still
holds the session or was already confirmed. A different password changes
nothing and the person can try the form again. The same rule applies to
a new invitee.

Adding a giving history from a claim link ends the login's other sessions
first, in the same way. An access token already handed out stays readable
by the Data API until it expires, at most an hour.

Asking to change the sign-in e-mail ends the login's other pending links too,
since it advances the epoch. While one member's request to a new address
holds that address's link unconfirmed, a second member's request to the same
address mails nothing there and never completes, and its own inbox reads the
same. The hold ends once the first member confirms the new address's link,
which only the address's owner can do. A second member may then ask again,
and only one login can take the address: the other request declines. An
abandoned request stops holding its address once it expires or its epoch ends.
The provider must keep its own e-mail-change, changed-address and "Password
changed" notices off, so the person meets only the organization's mail:
registration and invitation save a password.
