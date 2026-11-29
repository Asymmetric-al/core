# 0020. Recovery links go through one protected-action doorway on the organization's name, from its own sender

**Status:** Recorded on 2026-11-29 with N4, pull request 2a, of the Core CRM,
CMS and database foundation program (AL-2671; `adopt-tenant-owned-domains`
tasks 6.1 and 6.2). It describes the code as it is and ratifies no product
intent. Accepted platform intent is in
[`docs/adr/`](../../../../docs/adr/README.md); this record carries out
[ADR 0025](../../../../docs/adr/0025-producer-owned-protected-actions.md) and
the outbound-communications contract's protected-action clause as amended on
2026-11-29 (`openspec/contracts/outbound-communications.md#contract-78d554f2502880083119`).

## Context

Before this record, password recovery used the provider's own mail and its
callback page on every surface. A mail scanner that opened the provider's link
could use it up, the link came from the provider's address, and the provider
counted every request by the address of Core's server. With the
serve-under-paths switch on, recovery now runs on the organization's own name
and sender. With the switch off nothing a person meets changes: the provider's
mail, `/auth/callback` and `/forgot-password/callback` stay.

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
   the recovery request alone (`carriesNameGeneration` in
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
   or active), and while at least a second of it is left (30 minutes; the
   landing at most 15, never past the link). A newer link of the same kind for the same address replaces
   it. A change of the login's password advances the login's epoch
   (`private.login_link_epochs`), which ends every link and landing issued
   before it. Every refusal reads the same page.

4. **Recovery at the landing step.** Pressing the link proves the mailbox; the
   password is typed only at the landing step (ruling D4). Saving it unseals
   the token, redeems it with the provider, and confirms the landing only once
   that session stands, so an outage before then can be tried again. It then
   saves the password through that session, uses the landing and advances the
   epoch, and signs the person in afresh on the surface they asked from. A
   password the provider refuses is asked for again with its true reason; an
   outage reads as an outage and keeps the landing. Whatever fails after the
   save, the recovery session ends, the landing cookie is cleared and the epoch
   advances.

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
   client and exports only its calls: generate a link of a kind, redeem a
   token, and a fetch that forwards the visitor's address on the provider's
   Auth calls. Sign-in, the current-password check and recovery use that fetch
   when the key is set.

7. **A later producer.** A producer adds its kind, its landing step and its
   action to `doorway-producers.ts`; it gets no route, page or token system of
   its own (`tests/unit/auth/doorway.test.ts`, the claim-shaped producer).

## Consequences

The provider's own mail for public sign-up and recovery stays on until the
owner turns it off at switch-on. The hosted halves (each token kind, the
forwarded-address setting, the doorway's headers through the platform) are on
the coordinator's list.
