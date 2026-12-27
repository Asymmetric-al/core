# identity-and-access normative contract clauses

A section is binding only when the matching requirement unconditionally references
it. A proposed or historical section does not become accepted by residing here.
The reference, requirement identity, scenarios, and normal source-authority rules
form one contract. Preserve all clauses; see openspec/contracts/README.md.

<!-- prettier-ignore-start -->

<a id="contract-0230fbf26897d5fa3d4f"></a>

## Web Studio Capabilities Are Action-Specific And Independently Revocable

<!-- BEGIN CONTRACT {"id":"0230fbf26897d5fa3d4f","name":"Web Studio Capabilities Are Action-Specific And Independently Revocable"} -->

Phase 23 SHALL define distinct capabilities for ordinary Page/Article creation
and editing, placement, Navigation, shared content, Preview, release,
scheduling, Site design, Library organization, Topics, shared views, Trash and
permanent deletion, locale creation, Copy to Site, form definition/routing,
Media contribution/management/safety/Site use/disposition, search/share
configuration, export, import check, import commit, Content Health inspection,
owner recovery, diagnostics and production activation. A capability SHALL grant
only its named action and exact scope.

Authorship, lock ownership, Page visibility, folder membership, Topic
assignment, view ownership, task assignment, operations-row visibility, public
reach, Site access, staff role or access to a related screen SHALL NOT imply
another capability. Every mutation and sensitive private read SHALL reauthorize
at execution. Permission-filtered absence SHALL be non-enumerating; a user
without a capability SHALL not receive revealing counts, identities, labels,
lock-holder data, evidence or disabled owner actions.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-029692d18ea3835deea8"></a>

## Phase 3 Projection Widening Requires A Distinct Human

<!-- BEGIN CONTRACT {"id":"029692d18ea3835deea8","name":"Phase 3 Projection Widening Requires A Distinct Human"} -->

Projection changes MUST be classified server-side as narrow, neutral or widen.
Narrowing and neutral changes MUST apply immediately with audit; widening MUST
remain pending with the old policy effective until a second distinct human
approves. Reusing the contribution correction maker-checker engine MUST enforce
separation of duties at human/profile identity, regardless of role switching or
the unresolved financial correction-approval mode. Ambiguous changes and moves
between incomparable donor/missionary surfaces MUST count as widening. Approval
MUST recheck the base fingerprint and server-owned editable-tuple allowlist;
stale or concurrent decisions MUST fail without publishing. Baseline policy
changes MUST require super-admin authority. Rollback MUST be classified as an
inverse edit and pass the same controls. Audit MUST contain identifiers and
policy metadata rather than rendered PII.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-02eb35fb111fae62bdbf"></a>

## Sensitive Operations And Secrets Stay Behind The Server Boundary

<!-- BEGIN CONTRACT {"id":"02eb35fb111fae62bdbf","name":"Sensitive Operations And Secrets Stay Behind The Server Boundary"} -->

Sensitive operations and secrets MUST stay behind the server-side boundary, as
required by `platform-boundaries`. Payments, money movement, record mutation,
refunds, and secret-bearing integrations MUST run through server-side contracts
in the shared data-access layer, and the privileged admin data client MUST fail
closed (denying the operation) when it is unavailable rather than proceeding
without it.

Tenant secrets — payment keys, webhook secrets, and vendor credentials — MUST
remain readable only server-side and MUST NOT reach the browser, logs, or route
responses.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-055842524c3df2ad80c0"></a>

## Phase 3 Sensitive Fields Fail Closed On Every Surface

<!-- BEGIN CONTRACT {"id":"055842524c3df2ad80c0","name":"Phase 3 Sensitive Fields Fail Closed On Every Surface"} -->

Unclassified fields, unknown or dotted field keys and unregistered surfaces MUST
be omitted from donor, missionary, public and export projections. Unclassified
fields MUST receive the strictest internal/non-exportable posture. Authorized
Mission Control inspection MAY retain operational visibility under its own
capability and row floors; it MUST NOT make those fields externally available.
Processor identifiers MUST remain hard-locked off donor, missionary, public and
future narrow surfaces, and off bulk export; Mission Control finance visibility
MUST require the exact capability. Amended on 2026-11-17 by the owner's instruction
to implement the CRM, CMS and database plan: the one exception is the connected
processor account identifier of the gift's Legal Entity binding, which MAY be
given to the browser's payment library at checkout and in the donor portal's
payment-method change, because direct charges require it. It MUST stay off every
other donor, missionary, public and narrow surface, out of rendered markup other
than that library's initialization, and off bulk export. Internal notes, scores, care and security data
MUST NOT escape through templates, derived fields, search, caches or diagnostics.
Anonymous donor identity MUST be masked for missionary/public consumers while
remaining available to authorized finance, official-facts and audit consumers.
Accepted online guest gifts MUST retain a known Party/legal donor; only explicit
`unknown_offline` source intent may represent unknown identity.

New record families MUST remain blind until their owning phase supplies field
classification and exact row/purpose scope. The retired CRM→surface shadow-sync
stack MUST NOT be revived as an enforcement or synchronization dependency.

The AL-491 receipt-census clarification approved on 2026-10-05 at 04:44:28
UTC permits `receipts` to remain explicitly absent/reserved, bound to the exact
live inventory and repository/schema revision. Amended on 2026-11-17 by the owner's instruction
to implement the CRM, CMS and database plan: that binding is to the repository
field-policy classification manifest checked against the migrated schema, which
replaces the dated live capture; the receipt-fact tables that the money kernel
adds MUST be classified in that manifest when they are added, and stay blind
until then. It MUST have zero fabricated
columns and zero positive seed rows. `receipts` and prototype receipt aliases
MUST remain denied on every surface, including Mission Control, despite
permissive policy rows, category defaults or donation fallbacks. This disposition
qualifies only receipt census availability; all existing required columns still
require a reviewed census and seed. Phase 7 owns canonical source qualification;
Phase 18 owns artifacts and Phase 17 delivery.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-1b5c3c717cb6ed5ee0a6"></a>

## Phase 3 Role-scoped Access Uses One Projection Boundary

<!-- BEGIN CONTRACT {"id":"1b5c3c717cb6ed5ee0a6","name":"Phase 3 Role-scoped Access Uses One Projection Boundary"} -->

Phase 3 narrow-surface reads, writes and governed export MUST use one server-side,
subtract-only projection decision under the validated context above. Static
field policies MUST declare visibility, editability, exportability and sensitivity;
conditional ownership, relationship, anonymity, record-state and consent checks
MUST only remove access. Tenant remains the outer boundary. Financial records
MUST carry their exact immutable Legal Entity; missing, stale or out-of-scope
entity authority MUST fail closed before enumeration, counts, aggregation,
export or binding, with denied and absent rows indistinguishable. Site,
designation or a mutable Tenant default MUST NOT substitute for entity scope.

The Phase 3 typed capability registry MUST remain code-authoritative and its
capability/role inspection UI read-only. Capability tables, configurable grants,
tenant overrides and the full Phase 12 permission-management product MUST remain
deferred; dormant future seams MUST NOT change current decisions.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-1d455995bbcb2670bfe6"></a>

## Phase 3 Role-scoped Access Uses One Projection Boundary

<!-- BEGIN CONTRACT {"id":"1d455995bbcb2670bfe6","name":"Phase 3 Role-scoped Access Uses One Projection Boundary"} -->

Phase 3 narrow-surface reads, writes and governed export MUST use one server-side, subtract-only projection decision under the validated context above.

Static field policies MUST declare visibility, editability, exportability and
sensitivity across platform baseline defaults and tenant-scoped overrides for
admitted missionary supporter fields; conditional ownership, relationship,
anonymity, record-state and consent checks MUST only remove access. Under the
2026-11-30 founder amendment, the missionary surface MUST default to a
micro-CRM posture for direct, non-anonymous supporters of the missionary's
assigned fund(s) or project(s) (normal supporter fields visible and basic
contact fields editable by default), while organizations MAY granularly turn
individual permitted supporter fields' visibility and editability off or back
on through tenant-scoped field policies. Permanent non-toggleable floors MUST
keep other missionaries' donors and split-gift sibling lines, anonymous donor
identities, payment credentials / processor identifiers / raw bank decline
codes, staff-only or member-care notes, and contact details for indirect
church-remittance members who never gave directly withheld regardless of tenant
toggles. Tenant remains the outer boundary. Financial records MUST carry their
exact immutable Legal Entity; missing, stale or out-of-scope entity authority
MUST fail closed before enumeration, counts, aggregation, export or binding,
with denied and absent rows indistinguishable. Site, designation or a mutable
Tenant default MUST NOT substitute for entity scope.

The Phase 3 typed capability registry MUST remain code-authoritative and its
capability/role inspection UI read-only. Capability tables, configurable grants,
and the full Phase 12 permission-management product MUST remain deferred until
their owning phase activates; dormant capability seams MUST NOT change current
decisions.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-32ed29fc05d46209d189"></a>

## The Database Enforces The Tenant Boundary For Every Caller With A User Identity

<!-- BEGIN CONTRACT {"id":"32ed29fc05d46209d189","name":"The Database Enforces The Tenant Boundary For Every Caller With A User Identity"} -->

The database MUST enforce the tenant boundary, independently of application checks, for every caller that carries a user identity.

A browser on its own token, a server handler acting for a signed-in person and an
AI assistant acting for a person MUST reach tenant tables on that person's own
token, under row-level security that requires the row's tenant to equal the
request's active tenant and requires the request's one selected assignment to be
a live membership of the role class the policy asks for. A request that names no
tenant MUST read nothing, and a person's other memberships MUST add nothing to
the request.

A command function called by a person MUST take its actor from the session,
re-check in the database that person's membership, role class and the capability
the action requires for the tenant it is given, require a reason where the
contract says so, write every row under that tenant and commit atomically.
Governed tables, meaning money, memberships, audit, care, consent and Support Hub
audit, MUST grant no insert, update or delete to signed-in users.

A worker command MUST be executable only by the service key, MUST take no tenant
from its caller, and MUST derive the tenant from a stored anchor that the
guard-owned function reads again and confirms. Publish fulfilment MUST act only on
an unexpired, unused intent that the publisher's own token recorded, and MUST
check again that the publisher still holds the membership and capability. Gift
intake from the public site MUST derive the tenant from the Site row or the home record (the donor-portal host record, whose ID now means the Tenant's designated home domain) and MUST accept no tenant argument. A platform command
MUST check the operator list and the session's MFA assurance level inside the
function. An operator reading under a support grant MUST be admitted only by
staff-wide read policies, only while the grant is the caller's, unexpired and
unended and the caller is on the operator list, and MUST NOT be admitted by any
write policy or governed command. The direct service-key lane MUST be a frozen
allowlist that only shrinks.

The following are the stated application-enforced exceptions, and no other
caller with a user identity relies on application checks alone: row isolation
inside the `cms` schema, which Payload's access functions enforce through one
tenant-scoped collection factory, an actor port and a service port, while the
database confines Payload's runtime role to `cms` and gives signed-in and
anonymous roles no grant there; which Site a public gift arrived on or that it started in the account area on the home domain, the signed-in giver's verified user ID and the
fee-cover amount within a bound, which the intake command takes from the donor
server; that publish-fulfilment content is the serialized form of the versions
its intent names; and that an AI assistant's prepared effect waited for the
person's approval. Application-layer checks at the data-access boundary remain
required alongside the database checks, so that neither layer is the only line
of defense.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-3c4485064f0a1589d8fe"></a>

## Phase25 Guest-Origin Newsletter Recipient Access

<!-- BEGIN CONTRACT {"id":"3c4485064f0a1589d8fe","name":"Phase25 Guest-Origin Newsletter Recipient Access"} -->

Before the Q25 consumer is dispatched, P28 and P12 SHALL implement and qualify the already-ratified narrow guest-origin recipient-access extension. The recipient view SHALL project the same immutable P23 request to its frozen intended human only while current exact Page/typed-subject/purpose, field and safety authority still admits it. Guest origin SHALL NOT require a fabricated donor, supporter, follower, account linkage or fifth Tenant context. Read, Archive, Copy, authentication and replay SHALL preserve the original source identity and payload-access lifetime and SHALL NOT create a request, enrollment or broader permission.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-436d46a3230201d507bc"></a>

## Phase 3 Projection Widening Requires A Distinct Human

<!-- BEGIN CONTRACT {"id":"436d46a3230201d507bc","name":"Phase 3 Projection Widening Requires A Distinct Human"} -->

Projection changes MUST be classified server-side as narrow, neutral or widen, distinguishing platform-baseline widening from tenant-level missionary field toggles.

Narrowing and neutral changes MUST apply immediately with identifiers-only
audit. Under the 2026-11-30 founder amendment, **one authorized organization
administrator** MAY toggle visibility and editability of admitted supporter
fields off or back on for that tenant's missionaries immediately with
identifiers-only audit logging (organizations MAY optionally enable two-person
approval under stricter governance), and tenant toggles MUST NEVER widen
permanent hard-locked safety floors (other missionaries' donors/split lines,
anonymous donor identities, payment credentials / processor IDs / raw bank
decline codes, staff/member-care notes, or indirect church-remittance member
contact fields).

**Platform-wide baseline widening** (changing built-in cross-tenant defaults or
exposing newly classified fields) MUST remain pending with the old policy
effective until a second distinct authorized super-admin human approves.
Reusing the contribution correction maker-checker engine MUST enforce
separation of duties at human/profile identity regardless of role switching.
Ambiguous platform changes and moves between incomparable donor/missionary
surfaces MUST count as platform widening. Approval MUST recheck the base
fingerprint and server-owned editable-tuple allowlist; stale or concurrent
decisions MUST fail without publishing. Platform-baseline rollback MUST pass
the same classifier and approval. Audit MUST contain identifiers and policy
metadata rather than rendered PII.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-4de2fad90478b128abfe"></a>

## Active Editor Leases Coordinate Sessions Without Granting Authority

<!-- BEGIN CONTRACT {"id":"4de2fad90478b128abfe","name":"Active Editor Leases Coordinate Sessions Without Granting Authority"} -->

An Active Editor Lease SHALL identify one actor and editing session but SHALL
not itself grant read, write, restore, takeover or release authority. Every
renewal and mutation SHALL require current Phase 12 authorization, exact
resource scope, current Lease Generation and expected Source Revision. Same-
user tabs SHALL be separate sessions. Visible active sessions MAY renew while
the actor is actively reading or editing; hidden, suspended, crashed or
abandoned sessions SHALL stop renewal and cannot preserve authority
indefinitely.

Another session SHALL see only the current acknowledged draft, bounded holder
identity and last activity when independently authorized. **Take over editing**
SHALL require a separate current capability and SHALL checkpoint and transfer a
new generation atomically. The displaced session SHALL become read-only and
retain only tab-local compare/copy recovery. Session refresh SHALL preserve
acknowledged work but SHALL re-prove current lease, revision and permission
before another write.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-5bbb5cb71ecbee01498d"></a>

## Phase 22 Uses RLS And The Server Boundary As Defense In Depth

<!-- BEGIN CONTRACT {"id":"5bbb5cb71ecbee01498d","name":"Phase 22 Uses RLS And The Server Boundary As Defense In Depth"} -->

Private Phase 22 tables SHALL use forced tenant-aware RLS, structurally complete
same-scope foreign keys, explicit Data API grants, and server-only mutation
paths. Complex Page assignment, purpose, field, history-floor, candidate,
release, and action policy SHALL be evaluated by the server policy boundary;
RLS SHALL provide coarse structural containment and SHALL NOT depend on
recursive relationship queries, mutable user metadata, or large JWT grant
lists. Service-role access SHALL remain private and SHALL NOT bypass domain
authorization in application commands.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-6558a9766821b15e85c1"></a>

## Web Studio Human Identity And Scope Resolve Through Supabase And Phase 12

<!-- BEGIN CONTRACT {"id":"6558a9766821b15e85c1","name":"Web Studio Human Identity And Scope Resolve Through Supabase And Phase 12"} -->

Every authenticated Phase 23 human operation SHALL validate the current
Supabase Auth session and derive the Principal, actual actor, active Tenant
assignment, Tenant, environment, deliberately selected Site and exact BCP-47
locale server-side. Phase 12 SHALL resolve the exact purpose, action capability,
resource scope, governance epoch and required assurance. Clients, JWT metadata,
role strings, provider accounts, URLs, object keys, version IDs, relationships,
public display and prior access SHALL grant nothing.

`Payload Principal Link` SHALL be immutable attribution only. It SHALL NOT
create a Payload login, account, password, role, session, permission or fallback
identity. Site and locale switching SHALL be explicit, visible and non-
defaulting. A context change SHALL clear or re-prove volatile selections and
SHALL not silently carry a draft, action, count, object or permission into the
new scope.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-68b53defa2b044646e7a"></a>

## Phase 3 Projection Widening Requires A Distinct Human

<!-- BEGIN CONTRACT {"id":"68b53defa2b044646e7a","name":"Phase 3 Projection Widening Requires A Distinct Human"} -->

Projection changes MUST be classified server-side as narrow, neutral or widen, distinguishing platform-baseline widening from tenant-level missionary field toggles.

Narrowing and neutral changes MUST apply immediately with identifiers-only
audit. Under the 2026-11-30 founder amendment, **one authorized organization
administrator** MAY toggle visibility and editability of admitted supporter
fields off or back on for that tenant's missionaries immediately with
identifiers-only audit logging (organizations MAY optionally enable two-person
approval under stricter governance), and tenant toggles MUST NEVER widen
permanent hard-locked safety floors (other missionaries' donors/split lines,
anonymous donor identities, payment credentials / processor IDs / raw bank
decline codes, staff/member-care notes, or indirect church-remittance member
contact fields).

**Platform-wide baseline widening** (changing built-in cross-tenant defaults or
exposing newly classified fields) MUST remain pending with the old policy
effective until a different platform operator who holds the approval permission
approves (amended 2026-12-22, ADR-0228 and ADR-0211; before, a second
authorized super-admin).
Reusing the contribution correction maker-checker engine MUST enforce
separation of duties at human/profile identity regardless of role switching.
Ambiguous platform changes and moves between incomparable donor/missionary
surfaces MUST count as platform widening. Approval MUST recheck the base
fingerprint and server-owned editable-tuple allowlist; stale or concurrent
decisions MUST fail without publishing. Platform-baseline rollback MUST pass
the same classifier and approval. Audit MUST contain identifiers and policy
metadata rather than rendered PII.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-86b5bcd7f124b502ad47"></a>

## Review Staff Editing Settings Operations And Adoption Use Separate Capabilities

<!-- BEGIN CONTRACT {"id":"86b5bcd7f124b502ad47","name":"Review Staff Editing Settings Operations And Adoption Use Separate Capabilities"} -->

Phase 22 SHALL define distinct action capabilities for Page contribution, staff
content editing, candidate review, release, preview, operations inspection,
source-owner repair, settings read/change, measurement reporting, and D21 public
surface activation. A capability SHALL grant only its named action and exact
scope. Task assignment, operations-row visibility, content authorship, staff
role, or access to a related screen SHALL NOT imply another capability.
Operations-projection read, protected-evidence inspection, shared-task
management, and each owner-domain action SHALL be separate current
capabilities. Settings-summary read, protected history or consequence read, and
each owner-domain setting change SHALL likewise be authorized independently
before rows, counts, labels, timing, previews, or cached values are composed.
Permission-filtered absence SHALL NOT be replaced by a revealing disabled
control.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-8f2718c90641c2950a79"></a>

## Identity, Tenant, And Role Resolve Server-Side

<!-- BEGIN CONTRACT {"id":"8f2718c90641c2950a79","name":"Identity, Tenant, And Role Resolve Server-Side"} -->

The platform MUST establish identity, tenant, and role server-side, and the
client MUST NOT assert any of them. For a person, including an assistant
working in that person's session, protected operations MUST require a validated
Supabase session (the server validates the user, not an unverified token or
cookie claim). The server MUST resolve the acting profile, tenant, and role —
including staff subrole and tenant memberships — before running the operation.

An agent outside the app MUST use its own credential and MUST NOT use or
imitate a person's session. Its system entry MUST verify the credential and
the owner's live assignment on every request under
`The Database Enforces The Tenant Boundary For Every Caller With A User Identity`
(ADR-0224, amended 2026-12-25).

The role model is a fixed set: donor, missionary, staff, and admin, with staff
subroles (finance, mobilizer, development, HR, member care) refining staff. A
platform operator is not a role: the operator list that replaced `super_admin`
lets a person run platform commands and grants no tenant data access by itself
(amended 2026-12-22, ADR-0228). Portal-routing aliases are presentation only and MUST NOT
be treated as authorization.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-aec45f7f27fdb2adfe52"></a>

## Registered Service Commands Are Narrower Than Human Authority

<!-- BEGIN CONTRACT {"id":"aec45f7f27fdb2adfe52","name":"Registered Service Commands Are Narrower Than Human Authority"} -->

Every non-interactive Phase 23 worker, scheduler, compiler follow-up, search
indexer, form delivery executor, media processor, reconciliation scan and
recovery action SHALL execute through an explicitly registered code-owned
service command. The registration SHALL bind one purpose, allowed resource
families, exact scope derivation, bounded input, required source/expected state,
idempotency, retry and expiry behavior. A generic service account, database
role, provider credential, queue identity or `BYPASSRLS` SHALL NOT substitute
for product authorization.

Service commands SHALL carry opaque identifiers only where an owner decision
requires delayed work, reload authoritative state at execution, and refuse
stale, superseded, revoked or wrong-scope work. A service command SHALL not call
another owner's private writer, broaden record discovery, expose human-only
data or mint human authority.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-af71db6fdfc6ab3f2f22"></a>

## Capability Aggregation Uses One Validated Context

<!-- BEGIN CONTRACT {"id":"af71db6fdfc6ab3f2f22","name":"Capability Aggregation Uses One Validated Context"} -->

The current Phase 3/12 authorization target MUST resolve capabilities within one server-validated Tenant Authorization Context for the request or deferred operation. The accepted Phase 12 D12/D14 and ship-first rules supersede earlier shorthand that unions every active membership held by a person. Membership-backed human requests MUST select one currently valid Active Tenant Assignment and aggregate only grant sources applicable to that context before applying the tenant, Legal Entity, purpose and other subtract-only floors. Staff, donor and missionary hats MUST NOT implicitly widen one another.

Public/anonymous contexts MUST remain pinned to their exact server-validated Site/public-resource projection and MUST NOT gain internal grants or enqueue tenant mutations. A single-Tenant NHI MUST remain bounded by its own grants intersected live with its required human owner’s current resolved capabilities. An operator MUST remain bounded by the exact audited, purpose-bound, time-boxed tenant grant. The common PDP MUST preserve these variants rather than manufacture a member assignment for every principal.

Deferred member work MUST serialize and re-resolve its validated assignment. Deferred NHI/operator work MUST serialize only its appropriate source context reference and re-prove current identity, owner ceiling or operator grant, scope, purpose and capability at fire time. A previous favorable publication, membership list or cached union MUST NOT substitute for current authority.

The Phase 3 early code-registry and read-only UI scope MUST remain distinct from Phase 12’s later generated capability tables and grant product. This target amendment MUST NOT be interpreted as a claim that those foundations are implemented, a backward whole-phase delivery dependency, or authority to invent private participant admission. Durable MVP implementation observations remain evidence of their recorded scope, not permission to implement the superseded union.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-b17832f6692565948454"></a>

## Sensitive Actions Enforce Capabilities Server-Side

<!-- BEGIN CONTRACT {"id":"b17832f6692565948454","name":"Sensitive Actions Enforce Capabilities Server-Side"} -->

Sensitive and high-risk actions MUST resolve fine-grained capabilities
server-side from the actor's role, staff subrole, and tenant memberships, and
MUST deny on mismatch; UI hiding MUST NOT be treated as sufficient protection.
Capability resolution MUST happen behind the server boundary, not in the
browser.

Today the platform enforces granular capabilities for sensitive contribution
actions (for example, refunds, corrections, approvals, and provider actions
resolve distinct capabilities) and gates automation management behind an
explicit manage permission. Broader Mission Control access is currently uniform
across staff subroles in the MVP posture, with per-subrole narrowing reserved as
forward work; the durable direction is least privilege per subrole.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-c33aa773f794ff6080a6"></a>

## The Database Enforces The Tenant Boundary For Every Caller With A User Identity

<!-- BEGIN CONTRACT {"id":"c33aa773f794ff6080a6","name":"The Database Enforces The Tenant Boundary For Every Caller With A User Identity"} -->

The database MUST enforce the tenant boundary, independently of application checks, for every caller that carries a user identity.

A browser on its own token, a server handler acting for a signed-in person and an
AI assistant acting for a person MUST reach tenant tables on that person's own
token, under row-level security that requires the row's tenant to equal the
request's active tenant and requires the request's one selected assignment to be
a live membership of the role class the policy asks for. A request that names no
tenant MUST read nothing, and a person's other memberships MUST add nothing to
the request.

A command function called by a person MUST take its actor from the session,
re-check in the database that person's membership, role class and the capability
the action requires for the tenant it is given, require a reason where the
contract says so, write every row under that tenant and commit atomically.
Governed tables, meaning money, memberships, audit, care, consent and Support Hub
audit, MUST grant no insert, update or delete to signed-in users.

A worker command MUST be executable only by the service key, MUST take no tenant
from its caller, and MUST derive the tenant from a stored anchor that the
guard-owned function reads again and confirms. Publish fulfilment MUST act only on
an unexpired, unused intent that the publisher's own token recorded, and MUST
check again that the publisher still holds the membership and capability. Guest gift intake MUST derive the tenant from the active Site admitted for the request host. Signed-in gift intake on Core MUST derive the tenant from the first fund or worker designation, validate every line in that tenant and one legal entity, and require the verified login's live donor assignment there. Neither entry accepts a caller-supplied tenant. A signed-in gift MUST be refused before anything is written unless the login gives as its own giving record there: its account link, its one worker record or its donor record, or else the donor of the login's own Auth-confirmed address that no other login owns; a typed contact address MUST NOT choose the donor. A platform command
MUST check the operator list and the session's MFA assurance level inside the
function. An operator reading under a support grant MUST be admitted only by
staff-wide read policies, only while the grant is the caller's, unexpired and
unended and the caller is on the operator list, and MUST NOT be admitted by any
write policy or governed command. The direct service-key lane MUST be a frozen
allowlist that only shrinks.

The following are the stated application-enforced exceptions, and no other
caller with a user identity relies on application checks alone: row isolation
inside the `cms` schema, which Payload's access functions enforce through one
tenant-scoped collection factory, an actor port and a service port, while the
database confines Payload's runtime role to `cms` and gives signed-in and
anonymous roles no grant there; which Site a guest gift arrived on, the signed-in giver's verified user ID and the
fee-cover amount within a bound, which the intake command takes from the donor
server; that publish-fulfilment content is the serialized form of the versions
its intent names; and that an AI assistant's prepared effect waited for the
person's approval. Application-layer checks at the data-access boundary remain
required alongside the database checks, so that neither layer is the only line
of defense.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-c53c471a8dbcd1fa57d6"></a>

## Ministry Participation And Separately Owned Grants Are Independent And Revocable

<!-- BEGIN CONTRACT {"id":"c53c471a8dbcd1fa57d6","name":"Ministry Participation And Separately Owned Grants Are Independent And Revocable"} -->

Phase 9's organization-owned Ministry Assignment and Participant Membership MAY
associate several separately authenticated people with one ministry subject but
SHALL grant no Phase 22 or financial action. D1 Display Participants and Public
Page Contributor Assignments, notification choices, Phase 21's optional exact
Support Binding, and Phase 12 Support Workspace projection grants SHALL be
distinct prospective facts under their own authorities. A Page grant SHALL NOT
expose gifts or balances; a support grant SHALL NOT create Page or public-
display rights. Each fact SHALL be independently revocable with immediate
enforcement on the next request. Every support read or mutation SHALL resolve
the validated Principal, Active Tenant Assignment, Tenant, Legal Entity, exact
Support Assignment, purpose, projection, target, field set, history floor,
capability, and current authorization/governance epoch at the server boundary;
raw Data API or RLS visibility, JWT metadata, browser-selected scope, service
credentials, table ownership, and `BYPASSRLS` SHALL NOT substitute for that
decision. Rebinding a Ministry Assignment to another Support Assignment SHALL
NOT transfer or resurrect grants, participants, fields, history, or
notifications.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-d184265e6097d92d003d"></a>

## The Database Enforces The Tenant Boundary For Every Caller With A User Identity

<!-- BEGIN CONTRACT {"id":"d184265e6097d92d003d","name":"The Database Enforces The Tenant Boundary For Every Caller With A User Identity"} -->

The database MUST enforce the tenant boundary, independently of application checks, for every caller that carries a user identity.

A browser on its own token, a server handler acting for a signed-in person and an
AI assistant acting for a person MUST reach tenant tables on that person's own
token, under row-level security that requires the row's tenant to equal the
request's active tenant and requires the request's one selected assignment to be
a live membership of the role class the policy asks for. A request that names no
tenant MUST read nothing, and a person's other memberships MUST add nothing to
the request.

A command function called by a person MUST take its actor from the session,
re-check in the database that person's membership, role class and the capability
the action requires for the tenant it is given, require a reason where the
contract says so, write every row under that tenant and commit atomically.
Governed tables, meaning money, memberships, audit, care, consent and Support Hub
audit, MUST grant no insert, update or delete to signed-in users.

A worker command MUST be executable only by the service key, MUST take no tenant
from its caller, and MUST derive the tenant from a stored anchor that the
guard-owned function reads again and confirms. Publish fulfilment MUST act only on
an unexpired, unused intent that the publisher's own token recorded, and MUST
check again that the publisher still holds the membership and capability. Gift
intake from the public site MUST derive the tenant from the Site row or the
donor-portal host record and MUST accept no tenant argument. A platform command
MUST check the operator list and the session's MFA assurance level inside the
function. An operator reading under a support grant MUST be admitted only by
staff-wide read policies, only while the grant is the caller's, unexpired and
unended and the caller is on the operator list, and MUST NOT be admitted by any
write policy or governed command. The direct service-key lane MUST be a frozen
allowlist that only shrinks.

The following are the stated application-enforced exceptions, and no other
caller with a user identity relies on application checks alone: row isolation
inside the `cms` schema, which Payload's access functions enforce through one
tenant-scoped collection factory, an actor port and a service port, while the
database confines Payload's runtime role to `cms` and gives signed-in and
anonymous roles no grant there; which Site a public gift arrived on or that it
started on the donor-portal host, the signed-in giver's verified user ID and the
fee-cover amount within a bound, which the intake command takes from the donor
server; that publish-fulfilment content is the serialized form of the versions
its intent names; and that an AI assistant's prepared effect waited for the
person's approval. Application-layer checks at the data-access boundary remain
required alongside the database checks, so that neither layer is the only line
of defense.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-d5b1944180548d20688d"></a>

## Sensitive Actions Enforce Capabilities Server-Side

<!-- BEGIN CONTRACT {"id":"d5b1944180548d20688d","name":"Sensitive Actions Enforce Capabilities Server-Side"} -->

Sensitive and high-risk actions MUST resolve fine-grained capabilities
server-side from the actor's role, staff subrole, and tenant memberships, and
MUST deny on mismatch; UI hiding MUST NOT be treated as sufficient protection.
Capability resolution MUST happen behind the server boundary, not in the
browser.

Today the platform enforces granular capabilities for sensitive contribution
actions (for example, refunds, corrections, approvals, and provider actions
resolve distinct capabilities) and gates automation management behind an
explicit manage permission. Broader Mission Control access is currently uniform
across staff subroles in the MVP posture, with per-subrole narrowing reserved as
forward work; the durable direction is least privilege per subrole.

Organization-level fund management MUST require `contributions.manage_settings`, held today only by `tenant_admin`, with no new role or wider capability bundle.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-ea962786dbc04401b437"></a>

## Phase 27 bounded source actions preserve current authority

<!-- BEGIN CONTRACT {"id":"ea962786dbc04401b437","name":"Phase 27 bounded source actions preserve current authority"} -->

P12 SHALL register exact Request preparation/submission/review decision/requirement administration/exception/reviewer reassignment/correction/presentation, P15 report/read/correct/routing and P9 shared create/read/history/correct/restrict capabilities. Ordinary edit or reviewer power does not waive required review or grant money authority. Source projection widening obeys ADR0211; routine eligible writes under a qualified policy do not require supervisory approval. Re-prove current human or service acting context, source classification and current recipient ceilings at execution and result recovery.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-ee56b32263df54a7d4e3"></a>

## Phase 3 Sensitive Fields Fail Closed On Every Surface

<!-- BEGIN CONTRACT {"id":"ee56b32263df54a7d4e3","name":"Phase 3 Sensitive Fields Fail Closed On Every Surface"} -->

Unclassified fields, unknown or dotted field keys and unregistered surfaces MUST
be omitted from donor, missionary, public and export projections. Unclassified
fields MUST receive the strictest internal/non-exportable posture. Authorized
Mission Control inspection MAY retain operational visibility under its own
capability and row floors; it MUST NOT make those fields externally available.
Processor identifiers MUST remain hard-locked off donor, missionary, public and
future narrow surfaces, and off bulk export; Mission Control finance visibility
MUST require the exact capability. Internal notes, scores, care and security data
MUST NOT escape through templates, derived fields, search, caches or diagnostics.
Anonymous donor identity MUST be masked for missionary/public consumers while
remaining available to authorized finance, official-facts and audit consumers.
Accepted online guest gifts MUST retain a known Party/legal donor; only explicit
`unknown_offline` source intent may represent unknown identity.

New record families MUST remain blind until their owning phase supplies field
classification and exact row/purpose scope. The retired CRM→surface shadow-sync
stack MUST NOT be revived as an enforcement or synchronization dependency.

The AL-491 receipt-census clarification approved on 2026-10-05 at 04:44:28
UTC permits `receipts` to remain explicitly absent/reserved, bound to the exact
live inventory and repository/schema revision. It MUST have zero fabricated
columns and zero positive seed rows. `receipts` and prototype receipt aliases
MUST remain denied on every surface, including Mission Control, despite
permissive policy rows, category defaults or donation fallbacks. This disposition
qualifies only receipt census availability; all existing required columns still
require a reviewed census and seed. Phase 7 owns canonical source qualification;
Phase 18 owns artifacts and Phase 17 delivery.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-ef4ef18d6b8f09f884c1"></a>

## Tenant Isolation Is Enforced In Depth

<!-- BEGIN CONTRACT {"id":"ef4ef18d6b8f09f884c1","name":"Tenant Isolation Is Enforced In Depth"} -->

Tenant isolation MUST be enforced so that no request reads or mutates data
outside its own tenant and role scope. Application-layer checks at the data-
access boundary MUST be the primary enforcement, and database row-level
security MUST provide defense-in-depth backup; RLS MUST NOT be the only line of
defense, and UI hiding MUST NOT be treated as isolation.

Tenant-scoped tables MUST carry a tenant identifier and be governed by
row-level security. Internal and backup tables that should never be
publicly reachable MUST have access revoked rather than left open.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-fec38d5afad9f23ce175"></a>

## Public Preview Export Media And Diagnostics Have Separate Access Contracts

<!-- BEGIN CONTRACT {"id":"fec38d5afad9f23ce175","name":"Public Preview Export Media And Diagnostics Have Separate Access Contracts"} -->

The ordinary public Site SHALL use Phase 12's exact `public` projection context
and SHALL not require or vary by an authenticated session. Private Page Preview
and Whole-Site Preview SHALL require current exact Page or Site-wide Preview
authority on every route and asset request; candidate IDs, cookies, iframe
contexts and signed URLs SHALL not be bearer authority.

Private export artifacts, import plans, Media originals/quarantine/evidence,
Saved Library Views, Content Health details, version comparisons, lock-holder
identity and Trash/Purge evidence SHALL each require current purpose-specific
read/action capability and exact Tenant/resource scope before enumeration,
count, signed retrieval or diagnostic composition. Every export download SHALL
reauthorize and record a receipt. Public media delivery SHALL use only D1-
qualified immutable public routes and SHALL not expose private storage grants.

Engine Diagnostics SHALL require a current active incident, fresh AAL2,
separately granted diagnostic capability, exact least-disclosure scope and a
ledger record created before the read. Access SHALL default to 15 minutes,
never exceed 60 minutes, revoke immediately, return redacted read-only evidence
and grant no repair authority.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-ff4ce6b4558ae3584acc"></a>

## Identity, Tenant, And Role Resolve Server-Side

<!-- BEGIN CONTRACT {"id":"ff4ce6b4558ae3584acc","name":"Identity, Tenant, And Role Resolve Server-Side"} -->

The platform MUST establish a request's identity, tenant, and role server-side
from a validated session, and the client MUST NOT assert any of them. Protected
operations MUST require a validated Supabase session (the server validates the
user, not an unverified token or cookie claim), and the server MUST resolve the
acting profile, tenant, and role — including staff subrole and tenant
memberships — before running the operation.

The role model is a fixed set: donor, missionary, staff, admin, and
super_admin, with staff subroles (finance, mobilizer, development, HR, member
care) refining staff. Portal-routing aliases are presentation only and MUST NOT
be treated as authorization.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-fff227477a6c468c23d4"></a>

## The Database Enforces The Tenant Boundary For Every Caller With A User Identity

<!-- BEGIN CONTRACT {"id":"fff227477a6c468c23d4","name":"The Database Enforces The Tenant Boundary For Every Caller With A User Identity"} -->

The database MUST enforce the tenant boundary, independently of application checks, for every caller that carries a user identity.

A browser on its own token, a server handler acting for a signed-in person and an
AI assistant inside the app acting for a person MUST reach tenant tables on that person's own
token, under row-level security that requires the row's tenant to equal the
request's active tenant and requires the request's one selected assignment to be
a live membership of the role class the policy asks for. A request that names no
tenant MUST read nothing, and a person's other memberships MUST add nothing to
the request.

A command function called by a person MUST take its actor from the session,
re-check in the database that person's membership, role class and the capability
the action requires for the tenant it is given, require a reason where the
contract says so, write every row under that tenant and commit atomically.
Governed tables, meaning money, memberships, audit, care, consent and Support Hub
audit, MUST grant no insert, update or delete to signed-in users.

A worker command MUST be executable only by the service key, MUST take no tenant
from its caller, and MUST derive the tenant from a stored anchor that the
guard-owned function reads again and confirms. Publish fulfilment MUST act only on
an unexpired, unused intent that the publisher's own token recorded, and MUST
check again that the publisher still holds the membership and capability. Guest gift intake MUST derive the tenant from the active Site admitted for the request host. Signed-in gift intake on Core MUST derive the tenant from the first fund or worker designation, validate every line in that tenant and one legal entity, and require the verified login's live donor assignment there. Neither entry accepts a caller-supplied tenant. A signed-in gift MUST be refused before anything is written unless the login gives as its own giving record there: its account link, its one worker record or its donor record, or else the donor of the login's own Auth-confirmed address that no other login owns; a typed contact address MUST NOT choose the donor. A platform command
MUST check the operator list and the session's MFA assurance level inside the
function. An operator reading under a support grant MUST be admitted only by
staff-wide read policies, only while the grant is the caller's, unexpired and
unended and the caller is on the operator list, and MUST NOT be admitted by any
write policy or governed command. The direct service-key lane MUST be a frozen
allowlist that only shrinks.

An agent outside the app MUST reach tenant data, to read or to write, only through
a system entry of its own, which MUST be executable only by the service key and
MUST take no tenant, legal entity, owner, agent or right from its caller as a
fact. On every request the entry MUST derive the tenant from the stored
credential, which the guard-owned function reads again and confirms, and MUST
refuse unless the credential has not ended and belongs to the agent's current
credential epoch, the agent and the tenant are active, and the one assignment the
agent names is live. It MUST allow no more than the credential, the agent's own
grants and that assignment's rights at that moment all allow, and MUST apply the
owner's limits on fields. The proof and the work MUST be one transaction. An
agent's request MUST NOT set or imitate a person's session, MUST NOT count as
fresh human proof or as a second person's decision, and MUST NOT reach a person's
entry, a worker entry or a platform command.

The following are the stated application-enforced exceptions, and no other
caller with a user identity relies on application checks alone: row isolation
inside the `cms` schema, which Payload's access functions enforce through one
tenant-scoped collection factory, an actor port and a service port, while the
database confines Payload's runtime role to `cms` and gives signed-in and
anonymous roles no grant there; which Site a guest gift arrived on, the signed-in giver's verified user ID and the
fee-cover amount within a bound, which the intake command takes from the donor
server; that publish-fulfilment content is the serialized form of the versions
its intent names; which domain an agent's request came to, which its entry
compares with the credential's tenant; and that an AI assistant's or an agent's
prepared effect waited for the person's approval. Application-layer checks at the data-access boundary remain
required alongside the database checks, so that neither layer is the only line
of defense.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->
