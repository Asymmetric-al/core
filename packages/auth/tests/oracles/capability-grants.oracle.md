# Capability grants

## What this oracle owns

The promise that a request's capabilities come only from the grant sources that
apply to it: the active sources of its own tenant, under one assignment, through
the bundle table. It owns `resolveEffectiveCapabilities` and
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
resolveEffectiveCapabilities({
  tenantId: "a",
  sources: [financeRow("a"), donorRow("a")],
}); // → refused, or nothing: two assignments
resolveEffectiveCapabilities({
  tenantId: "a",
  sources: [namedGrant("super_admin")],
}); // → refused, or nothing: no such subject
resolveAssignmentCapabilities({
  membershipRole: "staff",
  staffRole: "finance",
  isTenantAdmin: true,
}); // → no care.access
```

## Where it is easy to get wrong

The obvious resolver walks the sources and unions whatever bundles each one
names. Every way that goes wrong widens a grant. A source of tenant `TENANT-A`
or `tenant-a ` is not tenant `tenant-a`, yet a case-folding or trimming
comparison lets it in. A suspended tenant administration still names a bundle.
A person who is both a donor and a finance officer holds two rows, and unioning
them gives the donor portal finance powers. A subject named `hasOwnProperty` or
`__proto__` finds something on a plain object's prototype. And tenant
administration feels like a superset of every staff hat, but it must not bring
`care.access`: Member Care stays sealed from an administrator who has not taken
the member-care sub-role.

## Laws

- `capabilities.resolve.union-of-the-sources`: a context of one tenant, active
  sources, at most one assignment and known subjects resolves to exactly the
  union of its sources' bundles, with no duplicate, in any order of sources.
- `capabilities.resolve.foreign-source-adds-nothing`: a source of another
  tenant adds nothing; resolution refuses or grants what the tenant's own
  sources grant.
- `capabilities.resolve.inactive-source-adds-nothing`: an inactive assignment
  or named grant adds nothing; resolution refuses or grants what the active
  sources grant.
- `capabilities.resolve.second-assignment-grants-nothing`: a context with more
  than one assignment grants nothing at all.
- `capabilities.resolve.unknown-subject-grants-nothing`: a role, sub-role or
  named subject the bundle table does not name, or a value that is not a grant
  source, grants nothing.
- `capabilities.resolve.no-tenant-grants-nothing`: a context that names no
  tenant, or is not a context with a list of sources, grants nothing.
- `capabilities.assignment.grants-its-hat-and-flag`: an assignment resolves to
  its hat's bundles, plus the tenant administrator's bundles only for a staff
  row with the flag.
- `capabilities.care.only-the-member-care-sub-role`: `care.access` is granted
  to the member-care staff row and to nothing else, tenant administration
  included.

The authority is ADR-0210 (the code registry and bundles are authoritative;
only applicable sources inside one tenant context; unrelated memberships never
union), ADR-0227 (authority is one active row; more than one row passes no
check; a request that names no tenant gets nothing; tenant administration is a
flag on a staff membership), `identity-and-access` (tenant isolation; sensitive
actions resolve from role, sub-role and memberships) and `platform-boundaries`
(Member Care is sealed; `tenant_admin` does not receive `care.access` by
default). When a law breaks, a request holds a capability that no applicable
grant gave it.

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
  assignments and for a context with no tenant.
- `planUnknown` and `owedWithoutUnknown` owe a refusal, or what the one known
  source beside the unknown one grants.
- `owedForAssignment` owes the hat's subject, plus the tenant administrator
  subject only when the row is staff and carries the flag.
- `owedCare` does not read the bundle table at all: it owes `care.access`
  exactly when the staff sub-role is member care, from the platform-boundaries
  requirement and the holder ADR-0210 names.

The bundle table (`ROLE_DEFAULT_BUNDLES`, `CAPABILITY_BUNDLES`) and the
capability registry (`CAPABILITY_REGISTRY`) are imported as data. ADR-0210
makes that code registry and its bundles authoritative, so the model trusts
them and this oracle does not judge them, as the money-units pilot trusts its
currency table. Only the care law states a holder independently of the table.

## Histories

- `localHistories` draws a tenant, an optional hat (donor, missionary or one of
  the five staff sub-roles), up to two tenant administration grants beside a
  staff row and the row's position among them. `localStates` reports no
  sources, a member row, tenant administration beside a staff row, the same
  grant twice and the row after a grant; a constructed history reaches each.
- `foreignHistories` adds one or two sources of another tenant at any
  position: a different tenant, the same name in another case, the same name
  with a trailing space, or an empty tenant. `foreignStates` reports a foreign
  source first, last, a near-miss tenant, an empty tenant, a foreign source
  that would add a capability, and only foreign sources.
- `inactiveHistories` marks at least one source inactive. `inactiveStates`
  reports an inactive assignment, an inactive named grant, an inactive source
  that would add a capability, and no active source.
- `rowsHistories` draws two or three assignments of any hats, with or without
  tenant administration. `rowsStates` reports the same hat twice, a staff row
  beside a member row, three rows, and rows with tenant administration.
- `unknownCases` is a fixed list of unknown subjects: member rows with a
  sub-role, unknown roles and sub-roles, names of object properties, a
  non-string sub-role and subject (among them a list whose text spells
  `member_care`), retired names (`platform_admin`, `super_admin`), a subject
  spelled like a hat, an unknown source kind (one of them carrying every field
  of an active finance row), and values that are not sources; three of them sit
  beside a known row.
- `noTenantCases` is a fixed list of contexts with an empty, missing or
  non-string tenant, and values that are not a context or whose sources are not
  a list.
- `assignmentCases` enumerates every legal hat with the flag off and on;
  `assignmentStates` reports the flag on a staff row, on a member row, and on
  the member-care row.

## Driver and check

`resolveContext` and `resolveUntypedContext` call `resolveEffectiveCapabilities`
once; `resolveAssignment` and `resolveCare` call `resolveAssignmentCapabilities`
once. Each records the capabilities returned, sorted, or the name of the error
thrown, so a crash is an observation the check can reject. `resolveCare`
records only whether `care.access` is present.

`checkUnion`, `checkForeign`, `checkInactive`, `checkRows`, `checkUnknown`,
`checkNoTenant`, `checkAssignment` and `checkCare` accept the observation only
when it equals a member of the model's allowed set. A refusal must be a
`CapabilityResolutionError`; any other error is a violation. A duplicate
capability shows in the sorted list and fails the exact union.

The calibrations plant the mistakes a tired implementer makes: dropping a named
grant, repeating a shared capability, unioning a foreign source, comparing
tenants without case, counting a suspended tenant administration, unioning two
hats, keeping only the first row, falling back to the donor-care bundle,
crashing on a prototype name, granting under an empty tenant, ignoring the
tenant administrator flag or honouring it on a donor row, giving care access to
tenant administration, and losing care access on the member-care row.

## Limits

- The bundle table and the registry are trusted, not judged. No law here says
  who should hold the refund, provider-action or correction-approval
  capabilities: accepted texts disagree there.
- A staff row whose sub-role is null is not generated. The resolver grants it
  the donor-care bundle, and no accepted text decides whether such a row holds
  anything.
- A named grant with no staff row beside it is not generated by the union law.
- Refusal and resolving only the applicable sources are both accepted for a
  foreign or inactive source; which error code is thrown is not part of any
  law.
- The active flag is generated as a boolean only. A source whose fields change
  between reads (a getter) is not generated.
- The tenant overrides argument is typed as `undefined` and is not generated.
- The order of the returned list and whether it is frozen are not asserted.
- The SQL capability function is not judged here; the real-stack parity suite
  compares it with the registry.
- Open gaps are listed in `capability-grants.oracle.gaps.json`.
