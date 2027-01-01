# ADR-0210: Code-authoritative capability foundation

**Status:** Accepted (Phase 3 A5 / D12 / ADR-B, with explicit later owner amendments; capabilities added 2026-11-17 for AL-2688).

This records accepted target intent for [AL-490](https://github.com/Asymmetric-al/core/issues/490),
not implementation, provider qualification or activation evidence.

## Context

Contribution operations already use fine-grained capabilities. Phase 3 needs a
shared foundation without prematurely building the configurable permission product.

## Decision

Keep one exhaustive typed code registry of capability metadata and role/subrole
bundles authoritative in Phase 3. The foundation inspection page is read-only;
policy or capability names are not editable grants. Resolve only applicable grant
sources inside one current server-validated Tenant Authorization Context, then
intersect the subtract-only floors. Unrelated memberships never union implicitly.

Defer `permission_capabilities` and `role_capability_grants` to Phase 12. Preserve
stable keys and a one-to-one future seeding shape so later generated tables are
additive consumers of code-owned meaning, not a competing definition store.
Reserved Tenant overrides remain dormant. The accepted Phase 12 context model
informs this contract without requiring the whole later grant product before
foundation delivery.

## Trade-offs and rejected alternatives

Reject database-authoritative editable capability definitions now: they lose
compile-time completeness and introduce synchronization and mutable-authority
risk for a read-only consumer. Reject a full CRUD matrix, group/inheritance and
impersonation product as Phase 3 scope. Code changes cost review and deployment,
but keep the early foundation exhaustive and testable. Later configurable grants
require their own owner implementation and qualification, not inferred completion.

## Consequences

Future implementation must prove positive behavior and negative disclosure cases
at the shared boundary, with exact scope, current authority and PII-minimized
evidence. Publication of this record does not complete those qualification tasks.

## Amendments

### 2026-11-17: Capabilities for the foundation commands (AL-2688)

- **Authority.** The owner's instruction of 17 November 2026 to implement the
  CRM, CMS and database plan ratifies the disposition its
  [section 14](../audits/core-crm-cms-database-target-architecture.md#14-required-future-documentation-decisions)
  lists for this record: keep it, and record what follows. This records intent,
  not implementation; the
  [implementation record](../audits/core-crm-cms-database-implementation-record.md)
  says what exists.
- **Names are defaults.** The names below and the bundles that hold them are
  the plan section 15.1 default taken under the implementation record (D-08),
  not fresh owner rulings.
- **New capabilities, with their default holders:** `people.manage_members`
  (tenant administrator); `sites.manage` (tenant administrator);
  `payments.manage_account` (tenant administrator); `web_studio.edit` (every
  staff sub-role); `web_studio.publish` (the development sub-role and the tenant
  administrator); `updates.review` (every staff sub-role);
  `safety.restrict_publication` (tenant administrator); `care.access` (the
  member-care sub-role); `imports.commit` (tenant administrator); `people.erase`
  (tenant administrator).
- **Moves and retirements.** Tenant administration is a flag on a staff
  membership and reaches the registry as the existing `tenant_admin` grant. The
  `platform_admin` grant is retired with `super_admin`: its contribution-settings
  bundle moves to the tenant administrator, and approving a widening of
  permissions has no holder until Phase 12. Contribution operations' own
  capability table is retired for the registry. The tenant administrator holds the full
  finance-approver bundle (implementation record, D-06). The 30 November 2026
  amendment below gives the starter Finance role refund and posted-gift
  correction approval, leaving provider actions with the tenant
  administrator. From WP10 an operator under a support grant receives one read-only bundle (proposed: `admin.dashboard.access` and
  `admin.reports.view`).
- **Nothing new about aggregation.** A request acts under one selected
  assignment, which the accepted identity-and-access contract already requires
  ([ADR-0227](0227-one-policy-pattern-and-the-carried-tenant.md)).
- **A function, not a table.** Command functions check a capability in the
  database through one SQL function that holds the bundle-to-capability
  mapping, and a test compares that function with the registry on every change.
  The capability tables stay deferred to Phase 12, as this record decides.

### 2026-11-26: The missionary's first capability (AL-2678)

- 2026-11-26: `partners.add` (`member:missionary`, bundle `missionary_partners`),
  D-16 ruling `reviews\decision-wp5-add-partner-entry.md`; withdrawable per
  tenant only once Phase 12's configurable grants exist.

### 2026-11-30: The starter Finance role prepares and approves (ADR-0245)

- [ADR-0245](0245-unified-supporter-portal-and-production-saas-readiness-seams.md)
  section 3 settles the holder question left open above: the starter `Finance`
  role holds both the preparation and the approval capabilities for refunds and
  posted-gift corrections (`contributions.run_refunds` and
  `contributions.approve_corrections`), and an organization may split them into
  separate roles. The tenant administrator keeps both.
- `contributions.use_provider_actions` is not named by that ruling and stays
  with the tenant administrator.
- [AL-2983](https://github.com/Asymmetric-al/core/issues/2983) implements
  these defaults in the `staff_finance` bundle and its SQL counterpart,
  `authz.assignment_capabilities`. The organization's approval policy still
  determines when a second person must decide.

### 2026-12-23: The seven Data Tools keys (AL-2548)

- `imports.view`, `imports.prepare`, `imports.run`, `imports.replace_values`,
  `imports.clear_values`, `imports.reverse` and `imports.switch` enter the
  registry with no holder: no bundle and no default subject has them. Phase 12's
  Data Tools module will grant them (Phase 30 decision 24). `imports.commit`
  keeps its holder and is not one of them.

### 2026-12-25: People on a support assignment (AL-1137)

- `field_accounts.view_own` (`member:missionary`, bundle `missionary_support`)
  opens the missionary's support page. It shows an account only with a live
  grant for that Support Assignment; neither gives the other.
- `field_accounts.manage_people` (the finance sub-role) records who takes part
  and gives or withdraws that access.

### 2026-12-26: Setting up expenses (AL-1184)

- `expenses.manage_program` (the finance sub-role) opens a Legal Entity's
  optional Expense Program and is needed for every change to it.
- `expenses.activate_program`, `expenses.assign_reviewer` and
  `expenses.cancel_program` (the finance sub-role) are authorized separately,
  as the Phase 21 decision log asks: turning the program on or replacing its
  setup, choosing its reviewer, and turning it off or dropping a start that is
  still to come. One command saves the setup and checks each right it needs.
- `expenses.review` (the finance sub-role) makes a person eligible as the
  reviewer. It opens nothing by itself, because no decision exists yet.

### Missionary publication (AL-1161)

- `field_accounts.manage_publication` belongs to `staff_finance`. It controls
  the prospective missionary presentation for a Legal Entity in scope. It grants
  no access to accounts, changes no entries and starts no account.

### 2026-12-27: Sending an expense (AL-1184)

- `expenses.submit_own` (`member:missionary`, bundle `missionary_support`)
  saves and sends the person's own expenses. Each needs a live place on the
  Support Assignment and a live grant for it as well; the right alone shows and
  changes nothing.
- `expenses.review` (the finance sub-role) now also reads the expenses that
  were sent, for the Legal Entities in scope. It still decides nothing.

### 2026-12-27: Deciding about an expense (AL-1192)

- `expenses.review` (the finance sub-role) now also approves, declines and asks
  for information. The right alone is not enough: the expense must have been
  sent to this person, who must still be able to review for its Legal Entity,
  must not take part in its work, and must not be the one who claims it, under
  any sign-in linked to them.
- No new capability and no new holder. An approval records an amount owed and
  moves no money.

### 2026-12-28: Handing over reimbursements (AL-1212, AL-1214)

- `expenses.reimburse` (the finance sub-role) reads what is owed for approved
  expenses, prepares and downloads a payment package, hands it over for a payment
  outside Asym, and records payments and returns.
- It is separate from `expenses.review`, because ADR-0104 keeps the approval and
  the handoff apart. Finance staff hold both today; a person who should only
  approve can be given a bundle without it.
- The right alone is not enough: nobody hands over or records a payment for their
  own expense, under any sign-in linked to them.
- It moves no money. Asym calls no provider, and a record says only that finance
  attests to the payment.

### 2026-12-29: Closing a support cycle (AL-1148, AL-1149)

- `field_accounts.close_cycles` (the finance sub-role) reads the review of a
  support cycle and what closed cycles say, and closes the cycle, for the Legal
  Entities in scope. Administrators do not hold it.
- How often cycles close is one choice for the whole organization. Making it
  needs the same right and every Legal Entity with Field Accounts in scope.
- The right changes no balance and holds back no gift. It closes no books and
  no accounting period: those keep the `accounting.*` rights.

### 2026-12-30: Checking the Field Accounts (AL-1150)

- `field_accounts.view_integrity` (the finance sub-role) reads what Asym's checks
  of the Field Accounts found, for the Legal Entities in scope: each problem, the
  accounts it affects and what was done about it. Administrators do not hold it.
- `field_accounts.repair_integrity` has a gift that a check found missing counted.
  It is separate because Phase 12 grants viewing a case and each repair apart.
  Finance staff hold both today.
- The right to repair is not enough by itself: nothing is added while the opening
  balance is in doubt, and only a later check closes the case.
- Nobody enters an amount with either right. Neither moves money, changes a closed
  cycle or holds back a gift.

### 2026-12-29: How long Field Accounts records are kept (AL-1217)

- `field_accounts.manage_records` (the finance sub-role and the tenant
  administrator, in the `FIELD_ACCOUNTS` group of both bundles) reads how long a
  legal entity's support and expense records are kept, chooses a period that the
  reviewed records schedule offers, places and releases a hold, and records the
  results that are due.
- It is separate from `field_accounts.view`, because reading the start status
  must not show which matters a hold is about.
- The right opens no record. A kind of record whose own page the holder cannot
  open shows its name alone, with no policy and no count. Nobody can add or change
  a schedule with it: schedules arrive reviewed, in a migration.
- It deletes nothing and moves no money.

### 2026-12-29: Preparing the start of Field Accounts (AL-1218)

- `field_accounts.prepare_opening` (the finance sub-role) reviews, prepares and
  withdraws the opening of one Legal Entity and currency. It also compares a
  prepared opening with the real gifts (AL-1219).
- Preparing is neither approving nor starting. ADR-0106 keeps one cutover, and
  that one (AL-1221) asks for its own right and its own fresh proof.
- It is separate from `field_accounts.manage_assignments`, so that a person can
  add Field Accounts without being able to state that nothing came before them.

### 2026-12-30: Checking the Field Accounts (AL-1150)

- `field_accounts.view_integrity` (the finance sub-role) reads what Asym's checks
  of the Field Accounts found, for the Legal Entities in scope: each problem, the
  accounts it affects and what was done about it. Administrators do not hold it.
- `field_accounts.repair_integrity` has a gift that a check found missing counted.
  It is separate because Phase 12 grants viewing a case and each repair apart.
  Finance staff hold both today.
- The right to repair is not enough by itself: nothing is added while the opening
  balance is in doubt, and only a later check closes the case.
- Nobody enters an amount with either right. Neither moves money, changes a closed
  cycle or holds back a gift.

## Related contracts

- [Amended Phase 3 PRD](../prds/sitestacker-parity/phase-03-minimum-permission-role-scoped-projection-foundation.md)
- [Document authority](../ai/document-authority.md)
- [Foundation change and future tasks](../../openspec/changes/sitestacker-parity/design.md#phase-3-foundation-governance--al-490)
- [ADR identity registry](registry.md)
