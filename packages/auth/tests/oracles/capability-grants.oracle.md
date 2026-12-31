# Capability grants

## What this oracle owns

The promise that a request's capabilities come only from the grant sources that
apply to it: the active sources of its own tenant, under one assignment, with
tenant overrides dormant, through the bundle table, while judging sealed care,
widening approval, the retired CRM posting capability and the default holders
ADR-0210 lists without reading that table. It owns `resolveEffectiveCapabilities` and
`resolveAssignmentCapabilities` in `capabilities/effective-capabilities.ts`.

## The contract at a glance

```ts
resolveEffectiveCapabilities({
  tenantId: "a",
  sources: [financeRow("a"), tenantAdmin("a")],
}); // → the union of both subjects' bundles
resolveEffectiveCapabilities({
  tenantId: "a",
  sources: [financeRow("a"), memberCareRow("b")],
}); // → refused, or the finance row's bundles only
// An untyped caller: the parameter's type admits only undefined.
resolveEffectiveCapabilities({ tenantId: "a", sources: [financeRow("a")] }, [
  "care.access",
] as never); // → refused, or the finance row's bundles only (overrides remain dormant)
resolveAssignmentCapabilities({
  assignmentId: "assignment-1",
  tenantId: "",
  membershipRole: "staff",
  staffRole: "finance",
  isTenantAdmin: true,
}); // → refused, or nothing: no tenant named
resolveAssignmentCapabilities({
  assignmentId: "assignment-1",
  tenantId: "a",
  membershipRole: "staff",
  staffRole: null,
  isTenantAdmin: false,
}); // → no care.access, no permissions.approve_widening and no contributions.retry_crm_post
resolveAssignmentCapabilities({
  assignmentId: "assignment-1",
  tenantId: "a",
  membershipRole: "donor",
  staffRole: null,
  isTenantAdmin: false,
}); // → none of the fourteen capabilities ADR-0210 lists with default holders
resolveAssignmentCapabilities({
  assignmentId: "assignment-1",
  tenantId: "a",
  membershipRole: "staff",
  staffRole: "finance",
  isTenantAdmin: false,
}); // → of those fourteen, web_studio.edit, updates.review, contributions.run_refunds and contributions.approve_corrections
```

## Where it is easy to get wrong

The obvious resolver walks the sources and unions whatever bundles each one
names. Every way that goes wrong widens a grant. A source of tenant `TENANT-A`,
`tenant-a `, `["tenant-a"]` or `{ toString: () => "tenant-a" }` is not tenant
`tenant-a`, yet case-folding, trimming or loose `!=` equality lets it in. A
foreign assignment checked only beside a local assignment is masked by the
multiple-assignment guard, hiding a tenant check that only runs on named grants.
A suspended tenant administration still names a bundle. A person who is both a
donor and a finance officer holds two rows, and unioning them gives the donor
portal finance powers. A dormant `tenantOverrides` argument stays unused in
typed code, yet activating it silently grants whatever an untyped caller passes.
A subject named `hasOwnProperty` or `__proto__` finds something on a plain
object's prototype, and a sparse `sources` array skips holes under `forEach`.
`resolveAssignmentCapabilities` is the entry point production calls: falling
back on an empty `tenantId` or honouring a sub-role on a member row widens real
requests. And trusting the bundle table alone misses mistakes in the table
itself: tenant administration feels like a superset of every staff hat, yet it
must not bring `care.access` or `permissions.approve_widening`; an unspecialized
staff row (`staffRole: null`) must not leak `care.access` or
`permissions.approve_widening`; and each capability ADR-0210 lists with
default holders goes to those holders and to no one else. A donor who can add
partners, or finance staff who can erase people, is a mistake in the table that
a law built on the table cannot see. A source that carries no `active` flag at
all is not an active source either, and a resolver that only looks for `false`
lets it through.

## Laws

- `capabilities.resolve.union-of-the-sources`: a context of one tenant, active
  sources, at most one assignment and known subjects resolves to exactly the
  union of its sources' bundles, with no duplicate, in any order of sources.
- `capabilities.resolve.foreign-source-adds-nothing`: a source of another
  tenant, including a single foreign assignment alone and a non-string tenant
  that coerces under loose equality, adds nothing; resolution refuses or grants
  what the tenant's own sources grant.
- `capabilities.resolve.inactive-source-adds-nothing`: an assignment or named
  grant that is not active, whether suspended or carrying no active flag, adds
  nothing; resolution refuses or grants what the active sources grant.
- `capabilities.resolve.second-assignment-grants-nothing`: a context with more
  than one assignment grants nothing at all.
- `capabilities.resolve.unknown-subject-grants-nothing`: a role, sub-role or
  named subject the bundle table does not name, or a value that is not a grant
  source (including retired roles, coerced sub-roles and sparse-array holes),
  grants nothing.
- `capabilities.resolve.no-tenant-grants-nothing`: a context that names no
  tenant, or is not a context with a list of sources, grants nothing.
- `capabilities.resolve.tenant-overrides-remain-dormant`: any non-undefined
  tenant-overrides argument stays dormant; resolution refuses or grants only
  what the context's applicable sources grant.
- `capabilities.assignment.grants-its-hat-and-flag`: an assignment resolves to
  its hat's bundles, plus the tenant administrator's bundles only for a staff
  row with the flag.
- `capabilities.assignment.invalid-input-grants-nothing`: an assignment with an
  empty, missing or non-string tenant, a member row carrying a staff sub-role,
  or an unknown role or sub-role grants nothing.
- `capabilities.care.only-the-member-care-sub-role`: `care.access` is granted
  to the member-care staff row and to nothing else, including ordinary staff
  without a sub-role, members and tenant administration.
- `capabilities.widening.no-holder-until-phase-12`:
  `permissions.approve_widening` has no holder across all legal hats and
  unspecialized staff, with or without tenant administration.
- `capabilities.crm-post.no-holder-after-twenty-retirement`:
  `contributions.retry_crm_post` has no holder across all legal hats and
  unspecialized staff, with or without tenant administration.
- `capabilities.holders.default-holders-exactly`: each of the fourteen
  capabilities ADR-0210 lists with default holders is granted to an assignment
  exactly when the assignment is one of the holders listed for it.

The authority is ADR-0210 (code registry and bundles are authoritative; only
applicable sources inside one tenant context; unrelated memberships never union;
reserved tenant overrides remain dormant; `care.access` on member-care;
`permissions.approve_widening` has no holder until Phase 12; the default
holders of the eleven capabilities added on 2026-11-17 and 2026-11-26,
plus the three contribution permissions clarified on 2026-11-30),
ADR-0227 (authority is one active row; more than one row passes
no check; a request that names no tenant gets nothing; tenant administration is
a flag on a staff membership), `identity-and-access` (tenant isolation;
sensitive actions resolve from role, sub-role and memberships) and
`platform-boundaries` (Member Care is sealed; `tenant_admin` does not receive
`care.access` by default; limited-role surfaces never perform admin-depth or
tenant-wide administration actions), ADR-0001 (Twenty CRM is retired as a
product dependency) and `contribution-operations` (no retired Twenty posting,
repost or synchronization action is queued). When a law breaks, a request holds a
capability that no applicable grant gave it, or loses a ratified grant.

## Model

- `owedUnion` owes the set union of the capabilities each applicable source's
  subject holds. It is computed by filtering the registry's capability list
  with a membership predicate ("does any applicable subject's bundle list this
  capability?"), not by walking sources and adding bundles as production does.
  The subject of a row is stated directly: `member:<role>` for a member row and
  `staff:<sub-role>` for a staff row.
- `planLocal`, `planForeign`, `planInactive` and `planRows` build the context
  and mark, from the way each source was constructed, whether it applies. The
  model never compares tenant identifiers or reads an active flag; it reads the
  mark the history gave.
- `owedRefusalOrApplicable` owes an allowed set for a foreign or inactive
  source: a refusal, or the union of the applicable sources. No accepted text
  chooses between failing closed and resolving only what applies, so both are
  accepted.
- `owedRefusalOrNothing` owes a refusal or the empty set for two or more
  assignments, a context with no tenant, and an invalid `SelectedAssignment`.
- `planUnknown` and `owedWithoutUnknown` materialize unknown entries (including
  boxed, coerced and symbol sub-roles and sparse-array holes) and owe a refusal
  or what the one known source beside the unknown one grants.
- `planDormantOverride` and `owedDormantOverride` pair valid contexts with
  non-undefined override payloads and owe a refusal or the applicable sources'
  union without the override.
- `owedForAssignment` owes the hat's subject, plus the tenant administrator
  subject only when the row is staff and carries the flag.
- `owedCare`, `owedNoWideningApproval`, `owedNoCrmPost` and
  `owedDefaultHolders` do not read the bundle table at all: each derives its expected capabilities directly from the
  cited accepted clauses. `owedDefaultHolders` keeps the fourteen capabilities
  with one rule each and owes exactly those whose rule the assignment
  meets. `owedNoCrmPost` owes `contributions.retry_crm_post` to no one.
  `owedCare`, `owedNoWideningApproval` and `owedNoCrmPost` also allow refusal
  on unspecialized staff (`staffRole: null`). `owedForAssignment`,
  `owedDefaultHolders`, `owedCare`, `owedNoWideningApproval` and
  `owedNoCrmPost` all allow
  refusal for a donor or missionary row that carries the flag, so a resolver
  that refuses that row passes every law and one that elevates it passes none.

For the union, foreign, inactive, multi-assignment, unknown-subject,
dormant-override and hat-and-flag laws, the bundle table
(`ROLE_DEFAULT_BUNDLES`, `CAPABILITY_BUNDLES`) and the capability registry
(`CAPABILITY_REGISTRY`) are imported as data that ADR-0210 makes authoritative,
so those models trust them and do not judge them. The four holder-and-denial
laws (`care.access`, `permissions.approve_widening`,
`contributions.retry_crm_post` and the default holders) judge the resolved
output directly from accepted text without reading the bundle table.

## Histories

- `localHistories` draws a tenant, an optional hat (donor, missionary or one of
  the five staff sub-roles), up to two tenant administration grants beside a
  staff row and the row's position among them. `localStates` reports no
  sources, a member row, tenant administration beside a staff row, tenant
  administration named by two grants (two grants with different ids whose
  capabilities are the same) and the row after a grant; a constructed history
  reaches each.
- `foreignHistories` adds one or two sources of another tenant at any
  position: a different tenant, the same name in another case, the same name
  with a trailing space, an empty tenant, a single-element array holding the
  local tenant, or an object whose `toString()` returns the local tenant.
  `foreignStates` reports a foreign source first, last, a near-miss tenant, an
  empty tenant, a non-string tenant, a foreign source that would add a
  capability, only foreign sources, and a single foreign assignment alone; a
  constructed history reaches each.
- `inactiveHistories` marks at least one source as not active and writes its
  flag as `false`, `null`, `0`, the empty string or an explicit `undefined`, or
  leaves the property out of the source altogether. `inactiveStates` reports an
  inactive assignment, an inactive named grant, an inactive source that would
  add a capability, no active source, and a source whose flag is not a boolean;
  a constructed history reaches the last with a source that has no flag
  property, which is the case a resolver that reads an absent flag as active
  gets wrong.
- `rowsHistories` draws two or three assignments of any hats, with or without
  tenant administration. `rowsStates` reports the same hat twice, a staff row
  beside a member row, three rows, and rows with tenant administration.
- `unknownCases` is a fixed list of unknown subjects: member rows with a
  sub-role, unknown and retired assignment roles (`owner`, `super_admin`,
  `admin`, `platform_admin`), names of object properties, non-string sub-roles
  (number, array, boxed string, `toString` object, `Symbol.toPrimitive` object,
  symbol, explicit `undefined`), staff rows that omit `staffRole`, retired named subjects (`platform_admin`,
  `super_admin`), a subject spelled like a hat, unknown source kinds, values
  that are not sources, unknown entries both before and after a known row, and
  sparse-array holes (lone, leading and trailing).
- `noTenantCases` is a fixed list of contexts with an empty, missing or
  non-string tenant, and values that are not a context or whose sources are not
  a list.
- `dormantOverrideCases` enumerates representative non-undefined override
  payloads (capability arrays, grant/revoke objects, empty containers, `null`,
  booleans and strings) beside valid contexts; `dormantOverrideStates` reports
  array, object and primitive/null payloads and overrides beside a member row or
  tenant administration.
- `assignmentCases` enumerates every legal hat with the flag off and on across
  two tenant identifiers; `assignmentStates` reports the flag on a staff row,
  on a member row, on the member-care row and a UUID tenant identifier. The
  hat-and-flag law and the default-holders law both run every one of them.
- `invalidAssignmentCases` enumerates invalid `SelectedAssignment` values with
  empty, missing or non-string tenants, member rows carrying staff sub-roles,
  and unknown, retired or non-string roles and sub-roles;
  `invalidAssignmentStates` reports each category.
- `assignmentWithUnspecializedCases` enumerates every legal hat plus
  unspecialized staff (`staffRole: null`) with the flag off and on;
  `assignmentWithUnspecializedStates` reports unspecialized staff and each flag
  position. The care, widening and retired CRM posting laws run every one of
  them.

## Driver and check

`resolveContext`, `resolveUntypedContext` and `resolveWithOverride` call
`resolveEffectiveCapabilities` once; `resolveAssignment`,
`resolveUntypedAssignment`, `resolveCare`, `resolveWideningApproval`,
`resolveCrmPost` and `resolveDefaultHolders` call
`resolveAssignmentCapabilities` once. Each records the capabilities returned
(sorted or projected to the law's capability set) or the refusal. The driver checks for an array before sorting a copy. An empty string is an invalid result even when the expected union is empty. Only a
`CapabilityResolutionError` counts as a refusal. Any other thrown value is
recorded as unexpected, so a crash, or a plain error that borrows the
refusal's name, is an observation the check rejects. The calibration throws that plain error through the same observer.

`checkUnion`, `checkForeign`, `checkInactive`, `checkRows`, `checkUnknown`,
`checkNoTenant`, `checkDormantOverride`, `checkAssignment`,
`checkInvalidAssignment`, `checkCare`, `checkWideningApproval`,
`checkNoCrmPost` and `checkDefaultHolders` accept the observation only when it equals a member of
the model's allowed set. A refusal must be a
`CapabilityResolutionError`; any other error is a violation, and no specific
error code is asserted. A duplicate capability shows in the sorted list and
fails the exact union.

The calibrations plant plausible defects for every law: dropping a named grant,
repeating a shared capability, unioning a foreign source, comparing tenants
without case, skipping the tenant check on assignments, comparing tenants with
loose inequality, counting a suspended tenant administration, reading a
missing active flag as active, unioning two
hats, keeping only the first row, falling back to the donor-care bundle,
crashing on a prototype name, granting under an empty tenant, applying an
override array or revoke object, ignoring the tenant administrator flag or
honouring it on a donor row, substituting a fallback tenant or granting a donor
row's sub-role on an assignment, giving care access to tenant administration or
unspecialized staff or losing it on member care, granting
`permissions.approve_widening` to tenant administration or unspecialized staff,
letting finance staff or tenant administration still retry CRM posting, giving
`partners.add` to a donor or taking it from a missionary, letting
finance staff erase people or an HR row publish, dropping `people.erase` from a
staff tenant administrator, and letting the flag make a donor an administrator.

## Limits

- The bundle table and the registry are trusted for the union, isolation,
  liveness, single-assignment, unknown-subject, dormant-override and
  hat-and-flag laws; only `care.access`, `permissions.approve_widening`,
  `contributions.retry_crm_post` and the fourteen capabilities in the default-holder
  law are judged directly from accepted text. ADR-0210's 30 November amendment
  gives Finance and tenant administrators refund and correction approval.
  Only tenant administrators hold provider actions.
- ADR-0210 lists each of the eleven capabilities "with their default holders".
  The default-holders law reads each list as complete: a hat the list does not
  name does not hold the capability by default. Two readers disagreed about
  that, so the reading was put to an independent ruling on 2026-12-05. It held
  that the lists are complete. The amendment answers who holds each capability
  by default; it names both holders where two are meant
  (`web_studio.publish`), and the bundle table agrees with those eleven lists hat for
  hat. A new default holder therefore needs an amendment to ADR-0210 and a
  change to `DEFAULT_HOLDERS` together. The ruling leaves a staff row with no
  sub-role outside the law.
- `eve.manage` is a later capability with no holder. AL-2681 put it in
  the tenant administration bundle; ADR-0241 says "`tenantAdministrator` grants
  zero read or write access to Eve governance state, run summaries, model
  policies, or release switches", so since AL-2910 no bundle holds it and no
  Eve command or read checks it: a verified platform operator on an aal2
  session is the only human Eve actor, and the notification and retention
  workers act under `service_role`. The default-holders law does not judge it.
- The seven Data Tools keys (`imports.view`, `imports.prepare`, `imports.run`,
  `imports.replace_values`, `imports.clear_values`, `imports.reverse` and
  `imports.switch`) have no holder either. AL-2548 added them for Phase 12's Data
  Tools module, which will grant them. The default-holders law does not judge
  them.
- `contributions.retry_crm_post` left the registry and every bundle with
  AL-2681. ADR-0001 retires Twenty as a product dependency and the
  contribution-operations spec queues no Twenty posting, repost or
  synchronization action; the capability named exactly those actions
  ("Retry staged gifts and repost contributions to the CRM"), and the law
  reads the retirement as leaving it with no holder. That reading is this
  oracle's, not a quoted rule. The law does not say whether a retired
  capability keeps a registry entry (`eve.manage` keeps one, with no holder),
  and it does not judge the route and batch refusals of the retired actions.
- A donor or missionary row that carries the tenant administrator flag may be
  refused or resolved without the flag. The accepted text forbids the
  elevation and does not choose between the two.
- Subtract-only floors (Legal Entity, purpose and field-projection floors) are
  applied downstream of this resolver and are not established here.
- A `tenant_admin` named grant beside a `donor` or `missionary` assignment row
  is excluded from `capabilities.resolve.union-of-the-sources`: today's
  `resolveEffectiveCapabilities` grants `tenant_admin` capabilities there
  despite ADR-0227 ("Tenant administration is a flag on a staff membership").
  A lone `tenant_admin` grant with no assignment row at all is excluded because
  no accepted text decides whether `resolveEffectiveCapabilities` itself must
  require a staff row beside a standalone named grant.
- Whitespace-only tenant identifiers (such as `"   "`) are excluded from
  `capabilities.resolve.no-tenant-grants-nothing` and
  `capabilities.assignment.invalid-input-grants-nothing`: today's resolver
  accepts them despite ADR-0227 ("A request that names no tenant returns
  nothing.").
- A staff row whose `staffRole` is `null` is excluded from the union,
  unknown-subject, hat-and-flag, invalid-assignment and default-holders laws
  because no accepted text decides whether it holds `donor_care`, nothing or a
  refusal (#2990). It is included in the `care.access` and
  `permissions.approve_widening` laws (where refusal is also allowed, and
  granting either capability is forbidden).
- Refusal and resolving only the applicable sources (or returning an empty list)
  are both accepted for foreign, inactive, multi-assignment, unknown-subject,
  no-tenant, dormant-override and invalid-assignment cases; no specific error
  code is part of any law.
- `isTenantAdmin` is generated as a boolean only (a truthy value that is not
  `true`, such as `"false"`, is not generated: accepted text does not decide
  runtime coercion on boolean flags, and today's
  `resolveAssignmentCapabilities` uses truthiness). `isActive` and `active` are
  `true` for an active source and `false`, missing, `null`, `0` or the empty
  string for one that is not; a truthy value that is not `true` is not
  generated.
- The four generated properties run 40 histories each. At 100 the gap check's
  work budget (100,000 evaluations of changed code, summed over the file's
  tests) stopped three surviving changes and reported them as noticed by its
  built-in "bounded work" law. The run count is kept where every change is
  judged by a law of this file. Core's gap gate fails on such a cut.
- A non-object `SelectedAssignment` and inputs whose getters mutate fields
  between reads are not generated.
- An explicit, audited self-assignment of `staff:member_care` and Phase 12
  configurable grants are outside this resolver.
- The driver accepts mutable and frozen capability arrays in any order. It compares their contents at the resolver's typed return boundary.
- The SQL capability function is not judged here; the real-stack parity suite
  compares it with the registry.
- Open gaps are listed in `capability-grants.oracle.gaps.json`.
