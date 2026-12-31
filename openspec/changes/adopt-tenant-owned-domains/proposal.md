# Change: Adopt Tenant-Owned Domains With Paths For The Dashboards

## Why

On 21 November 2026 the owner initially decided how organizations are addressed (superseded for sign-in, callbacks, session cookies and signed-in surfaces by the 2 December 2026 decision below):

> For the domain question, the decision is that every tenant's website and
> dashboards use 100% tenant-owned domains. The entire experience belongs to the
> tenant, with their branding and their URLs. Asym must not appear in those
> addresses or be a required domain dependency.
>
> Use the tenant's domain for the website, with paths for the dashboards.

The owner's examples were `https://ministry.org/` for the public website and
`/donor`, `/missionary` and `/admin` for the dashboards, with the note that
"These path names are illustrative. Reuse suitable existing route names where
possible." The decision adds that tenant-owned domains "are a core requirement, not an
optional customization added after onboarding", and that "Dashboard paths must
not be treated as security boundaries."

That replaced an accepted assumption. The
[CRM, CMS and database plan](../../../docs/audits/core-crm-cms-database-target-architecture.md),
ratified on 16 November 2026, gave every tenant platform subdomains and made a
custom domain an optional later addition. It also carried the organization's ID
in the page address of Mission Control and the missionary workspace, and gave the
donor portal a host of its own. Decision records, the Phase 4, 5, 17 and 24
requirements, OpenSpec requirements and three active changes repeat those
assumptions.

A revised domain and routing plan (revision 4 of 21 November 2026) was written
and checked against `develop`. It put twelve decisions to the owner. On
24 November 2026 a ruling under the owner's standing rule D-16 settled all
twelve; decision 1 kept paths on one domain (now dated history for signed-in
surfaces). The ruling records what that choice costs. Nothing in the ruling
commits money.

**Amended 2 December 2026 (issue #2877, item 61):** the owner decided: "sign-in
always happens on our own domain; the organization's domain shows the public
website and hands off to ours. Nothing new to build."
(https://github.com/Asymmetric-al/core/issues/2877#issuecomment-7348110177).
That decision supersedes the 21 November and 24 November clauses above wherever
they placed sign-in, callbacks, session cookies or signed-in surfaces on
tenant-owned names.

## What Changes

- **Accepted intent (amended 2 December 2026, item 61).** Each organization's
  public website is served on names the organization owns and Core has verified;
  nothing of that public website is served on an unverified name, and no
  Asym-domain stand-in serves the public website. Sign-in, callbacks, session
  cookies and signed-in surfaces (donor account, Mission Control, missionary
  workspace and Web Studio) live only on names Core controls. A public website
  hands visitors off to Core's own name to sign in and returns only to public
  pages on the organization's active names; every sign-in, callback,
  session-cookie-setting, session-cookie-refresh and signed-in route is refused on
  organization-owned names.
- **Historical 24 November 2026 home-domain model (superseded 2 December 2026
  for signed-in surfaces).** The earlier model placed the donor account
  (`/donor-dashboard`), Mission Control (`/admin`), the missionary workspace
  (`/missionary`) and sign-in under paths on one tenant-owned home domain. Under
  item 61, public pages use organization-owned names and signed-in browser
  work stays on Core's own names. The API and Remote MCP use the verified,
  active home domain without a browser session (#2898, 23 December 2026).
- **The twelve rulings** of 24 November 2026, recorded in `design.md` with the
  2 December 2026 amendment stating which rulings and clauses are superseded.
- **Spec deltas:** `platform-product-intent` adds a requirement that public
  websites use verified tenant-owned names while sign-in, callbacks, session
  cookies and signed-in surfaces stay on Core-controlled names;
  `platform-surfaces` modifies the donor portal and public website requirements
  so sign-in and the donor account live only on names Core controls and public
  websites hand off without serving sign-in or session cookies.
- **Contract sections:** new content-addressed sections replace the "portal
  host" and "Asym doorway origin at startup" clauses in the `platform-surfaces`,
  `identity-and-access` and `outbound-communications` contracts; the active
  changes that bind them (`add-multi-site-management`,
  `build-crm-cms-database-foundation`, `sitestacker-parity`) re-point to them.
- **Documents edited at the clause, each the smallest rewording:** the plan
  (sections 5, 6.6, 8, 9, WP2, WP3, WP7, WP8, WP12, 13, 15), the implementation
  record, ADR-0025, 0037, 0174, 0185, 0193 to 0199, 0224, 0227 and 0236, the
  Phase 4, 5, 12, 17 and 24 requirements, the enterprise-identity
  specification, and the environment, release and architecture guides.
- **New packages N1 to N8**, their order and what each waits for, in
  `design.md` and `tasks.md`.

## Authority And Its Limits

- The owner's decision of 2 December 2026 on item 61 of issue #2877 governs
  wherever it supersedes the earlier 21 November 2026 decision and 24 November
  2026 D-16 ruling: sign-in, callbacks, session cookies and signed-in surfaces
  stay on names Core controls, while organization-owned names carry public
  websites only. The 21 November and 24 November rulings remain authoritative
  only for the parts not superseded (recorded by section in `design.md`).
- This change records intent. Nothing in it says or implies that a package is
  built. What is implemented, integrated or verified is recorded only in the
  [implementation record](../../../docs/audits/core-crm-cms-database-implementation-record.md).
- Every item `design.md` lists as not verified stays a question until the
  package named for it proves it. A failed proof with no named fallback stops
  its package and returns to the owner.
- **Left open (the owner's):** (1) whether the serving-under-paths routing built
  for signed-in pages on an organization's name is removed (asked 3 December
  2026; mailed links that end in a session are already decided for Core's names
  under item 61); and (2) whether the Platform API and Remote MCP may use
  a Core address for an organization without a verified domain (the owner
  confirmed the verified, active home domain on 23 December 2026 in
  [#2898](https://github.com/Asymmetric-al/core/issues/2898#issuecomment-7978759757)).
- **Decided by the owner on 28 December 2026** (was open point 3): donor accounts
  of different organizations are fully separate for the donor. Each
  organization's donor account has its own address on a name Core controls,
  `<organization>.<donor account zone>`, and no page offers a choice between
  organizations. See `design.md`, the amendment of 28 December 2026.

## Non-Goals

- No application code, migration, test of behaviour, configuration, workflow or
  deployment. Each package N1 to N8, and the amended WP3a, WP3b and WP2c parts,
  makes those in its own change.
- No briefs for N1 to N8, and no decision beyond the ruling.
- No spending: managed routing is not bought (ruling 2).
- Current-behaviour documents that must change with code (`docs/security/*`,
  the data-access boundary guide, README files) stay with their packages.

## Affected Capabilities And Sources

- Capabilities: `platform-product-intent`, `platform-surfaces`; contract sections
  of `platform-surfaces`, `identity-and-access` and `outbound-communications`.
- Active changes updated in their own deltas: `build-crm-cms-database-foundation`
  (design, tasks, its `identity-and-access` delta), `add-multi-site-management`
  (its `platform-surfaces` delta and prose), `sitestacker-parity` (its
  `platform-product-intent` and `outbound-communications` deltas),
  `add-donor-dashboard-depth` (one scenario line).
- Sources: the owner's decision of 2 December 2026 (issue #2877, item 61), the
  earlier owner decision of 21 November 2026, the revised routing plan
  (revision 4), the ruling of 24 November 2026, the plan, the implementation
  record and the decision records named above.

## Rollback

Every artifact here is documentation. Reverting this change's commits restores
the earlier text; the content-addressed contract sections added here stay in
their files as unreferenced history, as the contracts README prescribes. A
package that has already shipped against this decision must be reconciled by
its own change.
