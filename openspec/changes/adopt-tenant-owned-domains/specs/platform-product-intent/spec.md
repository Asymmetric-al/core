# Delta for Platform Product Intent

## ADDED Requirements

### Requirement: Public Websites Use Tenant-Owned Names While Sign-In Stays On Core Names

A Tenant's public website SHALL be served on names the Tenant owns and Core has verified; sign-in, callbacks, session cookies, and signed-in surfaces SHALL be served only on names Core controls, with a validated hand-off to Core's name and public-page return to an active name of the same Tenant, and every sign-in, callback, session-cookie-setting, session-cookie-refresh, and signed-in route refused on Tenant-owned names.

#### Scenario: A Tenant's website uses its own domain while sign-in and dashboards stay on Core names

- GIVEN a Tenant has a verified, active public website domain `ministry.org`
- WHEN a visitor uses the public website and chooses to sign in, or a donor, a
  missionary, or a staff member uses their signed-in surface
- THEN the public website is served on `ministry.org` with no sign-in form,
  callback, session cookie, or session-cookie refresh on `ministry.org`
- AND the sign-in link hands the visitor off to a name Core controls, where
  sign-in, callbacks, session cookies, the donor account, signed-in or
  repeat-gift checkout, the missionary workspace, and Mission Control are served
- AND any return address back from Core's name targets only a public page on one
  of the organization's own active names so the hand-off cannot be used as an
  open redirect
- AND every login page, callback, session-cookie-setting route, signed-in page,
  and public-page session-cookie refresh requested on `ministry.org` is refused

#### Scenario: A Tenant has no verified name yet

- GIVEN a provisioned Tenant whose own names have not passed Core's verification
- WHEN anyone tries to reach that Tenant's public website
- THEN nothing of that Tenant's public website is served on an unverified name
- AND no Asym-domain address is offered as a stand-in public website, while
  sign-in and signed-in surfaces remain on names Core controls

#### Scenario: A Tenant loses its domain

- GIVEN a Tenant's public website domain lapses or stops pointing to the
  platform
- WHEN visitors try to reach it or HTTPS control of the name passes back to
  another server
- THEN Core fences that name and serves no sign-in form, callback, or session
  cookie on it
- AND no returning browser holds a Core session cookie for that name, while
  signed-in accounts on Core's own names remain unaffected

#### Scenario: A script runs on a public page of a Tenant-owned domain

- GIVEN a staff member, missionary, or donor is signed in on a name Core
  controls
- WHEN a page of the public website on `ministry.org` runs a script
- THEN no Core session cookie is present on `ministry.org`, because session
  cookies are host-only and issued exclusively on names Core controls
- AND public-page protections (page content security policy, security headers,
  rich-text sanitization, third-party script limits, and no service workers)
  still apply on `ministry.org`
- AND authorization on Core's own names still comes only from the person's
  membership, database checks, and Core's session and fresh-proof controls
