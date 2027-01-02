# Capability registry (#492; AL-2675)

`packages/auth/capabilities/**` holds the Phase 3 code-authoritative capability
registry ([ADR-0210](../../adr/0210-code-authoritative-capability-foundation.md),
D12, amended 2026-11-17). `@asym/auth` exports it as `./capabilities` since
AL-2675 (WP2a), which also gave the database its copy of the mapping: the SQL
function `authz.assignment_capabilities(assignment_id)`, which human commands
call through `tenant_guard.begin_human_command(tenant, capability)`. A
real-stack test compares the two for every grant subject and the
tenant-administrator flag
(`tests/unit/acceptance/issue-2675/capability-parity.realstack.acceptance.test.ts`);
change both together. There are no capability tables.

| File                        | Contents                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------ |
| `registry.ts`               | `CAPABILITY_REGISTRY`, `Capability`, `CAPABILITY_KEY_PATTERN`                              |
| `bundles.ts`                | `CAPABILITY_BUNDLES`, `GrantSubjectKey`, `ROLE_DEFAULT_BUNDLES`                            |
| `errors.ts`                 | `CapabilityResolutionError` and its codes                                                  |
| `effective-capabilities.ts` | `resolveEffectiveCapabilities`, `resolveAssignmentCapabilities` and the grant-source types |
| `rows.ts`                   | `capabilityRegistryRows()` seeding shape                                                   |

## Atoms

`Capability = keyof typeof CAPABILITY_REGISTRY`, so any other string is a type
error. Keys match `^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$`. Every entry carries
`label`, `description`, `domain` and `source: "code"`.

| Capability                               | Domain              | Origin                               |
| ---------------------------------------- | ------------------- | ------------------------------------ |
| `contributions.view_detail`              | contributions       | `ContributionCapability`             |
| `contributions.request_corrections`      | contributions       | `ContributionCapability`             |
| `contributions.manage_table_preferences` | contributions       | `ContributionCapability`             |
| `contributions.apply_corrections`        | contributions       | `ContributionCapability`             |
| `contributions.manage_receipts`          | contributions       | `ContributionCapability`             |
| `contributions.approve_corrections`      | contributions       | `ContributionCapability`             |
| `contributions.run_refunds`              | contributions       | `ContributionCapability`             |
| `contributions.use_provider_actions`     | contributions       | `ContributionCapability`             |
| `contributions.manage_settings`          | contributions       | `ContributionCapability`             |
| `accounting.view`                        | accounting          | Phase 20, P20-01 (AL-1041)           |
| `accounting.manage_setup`                | accounting          | Phase 20, P20-01 (AL-1041)           |
| `accounting.confirm_policy`              | accounting          | Phase 20, P20-12 (AL-1052)           |
| `accounting.release`                     | accounting          | Native books, 4 (AL-1063)            |
| `accounting.adjust_closed_periods`       | accounting          | Native books, 3.1 (AL-3702)          |
| `accounting.open_closed_periods`         | accounting          | Native books, 3.5 (AL-3702)          |
| `field_accounts.view`                    | field_accounts      | Phase 21, P21-02 (AL-1134)           |
| `field_accounts.view_assignments`        | field_accounts      | Phase 21, P21-04 (AL-1136)           |
| `field_accounts.manage_assignments`      | field_accounts      | Phase 21, P21-04 (AL-1136)           |
| `field_accounts.manage_people`           | field_accounts      | Phase 21, P21-05 (AL-1137)           |
| `field_accounts.close_cycles`            | field_accounts      | Phase 21, P21-16 (AL-1148)           |
| `field_accounts.view_integrity`          | field_accounts      | Phase 21, P21-18 (AL-1150)           |
| `field_accounts.repair_integrity`        | field_accounts      | Phase 21, P21-18 (AL-1150)           |
| `field_accounts.manage_records`          | field_accounts      | Phase 21, P21-84 (AL-1217)           |
| `field_accounts.prepare_opening`         | field_accounts      | Phase 21, P21-85 (AL-1218)           |
| `field_accounts.correct_opening`         | field_accounts      | Phase 21, P21-89 (AL-1222)           |
| `field_accounts.start`                   | field_accounts      | Phase 21, P21-88 (AL-1221)           |
| `field_accounts.manage_publication`      | field_accounts      | Phase 21, P21-29 (AL-1161)           |
| `field_accounts.view_own`                | field_accounts      | Phase 21, P21-05 (AL-1137)           |
| `expenses.manage_program`                | expenses            | Phase 21, P21-52 (AL-1184)           |
| `expenses.activate_program`              | expenses            | Phase 21, P21-52 (AL-1184)           |
| `expenses.assign_reviewer`               | expenses            | Phase 21, P21-52 (AL-1184)           |
| `expenses.cancel_program`                | expenses            | Phase 21, P21-52 (AL-1184)           |
| `expenses.reimburse`                     | expenses            | Phase 21, P21-79 (AL-1212)           |
| `expenses.review`                        | expenses            | Phase 21, P21-52 (AL-1184)           |
| `expenses.submit_own`                    | expenses            | Phase 21, P21-52 (AL-1184)           |
| `crm.gift_history.manage_view_defaults`  | crm                 | `ContributionCapability`             |
| `admin.dashboard.access`                 | admin               | `StaffCapability` (retired)          |
| `admin.crm.manage`                       | admin               | `StaffCapability` (retired)          |
| `admin.gifts.manage`                     | admin               | `StaffCapability` (retired)          |
| `admin.reports.view`                     | admin               | `StaffCapability` (retired)          |
| `permissions.view`                       | permissions         | Meta-capability (Phase 3 Module 5)   |
| `permissions.propose_widening`           | permissions         | Meta-capability (maker)              |
| `permissions.approve_widening`           | permissions         | Meta-capability (checker)            |
| `people.manage_members`                  | people              | Plan 5.4 (AL-2675)                   |
| `people.erase`                           | people              | Plan 5.4 (AL-2675)                   |
| `sites.manage`                           | sites               | Plan 5.4 (AL-2675)                   |
| `payments.manage_account`                | payments            | Plan 5.4 (AL-2675)                   |
| `web_studio.edit`                        | web_studio          | Plan 5.4 (AL-2675)                   |
| `web_studio.publish`                     | web_studio          | Plan 5.4 (AL-2675)                   |
| `updates.review`                         | updates             | Plan 5.4 (AL-2675)                   |
| `safety.restrict_publication`            | safety              | Plan 5.4 (AL-2675)                   |
| `care.access`                            | care                | Plan 5.4 (AL-2675)                   |
| `workspace_guide.manage`                 | workspace_guide     | Workspace depth (AL-2147)            |
| `workspace_resources.manage`             | workspace_resources | Workspace depth (AL-2145)            |
| `imports.commit`                         | imports             | Plan 5.4 (AL-2675)                   |
| `imports.view`                           | imports             | Phase 30, P30-F05 (AL-2548)          |
| `imports.prepare`                        | imports             | Phase 30, P30-F05 (AL-2548)          |
| `imports.run`                            | imports             | Phase 30, P30-F05 (AL-2548)          |
| `imports.replace_values`                 | imports             | Phase 30, P30-F05 (AL-2548)          |
| `imports.clear_values`                   | imports             | Phase 30, P30-F05 (AL-2548)          |
| `imports.reverse`                        | imports             | Phase 30, P30-F05 (AL-2548)          |
| `imports.switch`                         | imports             | Phase 30, P30-F05 (AL-2548)          |
| `partners.add`                           | partners            | D-16 ruling on Add Partner (AL-2678) |
| `system_messages.reply.manage`           | system_messages     | Phase 17, reply challenge (AL-1806)  |
| `eve.manage`                             | eve                 | No holder since AL-2910 (ADR-0241)   |

## Bundles

Each chain is a strict superset at every step. The contribution chain
reproduces the incumbent tiers less the retired CRM posting atom (3 / 5 / 8 /
10 atoms).

| Bundle                  | Atoms                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `staff_base`            | the four `admin.*` atoms (once the retired `STAFF_SUBROLE_CAPABILITIES`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `donor_care`            | `view_detail`, `request_corrections`, `manage_table_preferences`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `finance_staff`         | `donor_care` + `apply_corrections`, `manage_receipts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `finance_approver`      | `finance_staff` + `approve_corrections`, `run_refunds`, `use_provider_actions`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `contribution_admin`    | `finance_approver` + `manage_settings`, `crm.gift_history.manage_view_defaults`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `staff_finance`         | `web_studio.edit`, `updates.review` + `finance_staff` + `approve_corrections`, `run_refunds`, `accounting.view`, `accounting.manage_setup`, `accounting.confirm_policy`, `accounting.release`, `accounting.adjust_closed_periods`, `field_accounts.view`, `field_accounts.view_assignments`, `field_accounts.manage_assignments`, `field_accounts.manage_records`, `field_accounts.manage_people`, `field_accounts.manage_publication`, `field_accounts.close_cycles`, `field_accounts.view_integrity`, `field_accounts.repair_integrity`, `field_accounts.prepare_opening`, `field_accounts.start`, `field_accounts.correct_opening`, `expenses.manage_program`, `expenses.activate_program`, `expenses.assign_reviewer`, `expenses.cancel_program`, `expenses.review`, `expenses.reimburse` |
| `staff_mobilizer`       | `web_studio.edit`, `updates.review` + `donor_care`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `staff_development`     | `web_studio.edit`, `updates.review` + `donor_care` + `web_studio.publish`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `staff_hr`              | `web_studio.edit`, `updates.review` + `donor_care`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `staff_member_care`     | `web_studio.edit`, `updates.review` + `donor_care` + `care.access`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `tenant_administration` | `people.manage_members`, `people.erase`, `sites.manage`, `payments.manage_account`, `web_studio.publish`, `safety.restrict_publication`, `imports.commit`, `accounting.view`, `accounting.manage_setup`, `accounting.confirm_policy`, `accounting.release`, `accounting.adjust_closed_periods`, `accounting.open_closed_periods`, `workspace_guide.manage`, `workspace_resources.manage`, `system_messages.reply.manage`, `field_accounts.view`, `field_accounts.view_assignments`, `field_accounts.manage_assignments`, `field_accounts.manage_records`                                                                                                                                                                                                                                      |
| `permissions_viewer`    | `permissions.view`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `permissions_proposer`  | `permissions_viewer` + `permissions.propose_widening`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `permissions_approver`  | `permissions_proposer` + `permissions.approve_widening`; held by no subject until Phase 12                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `missionary_partners`   | `partners.add`; held by `member:missionary` alone, never by a staff subject or `tenant_admin`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `missionary_support`    | `field_accounts.view_own`, `expenses.submit_own`; held by `member:missionary` alone, never by a staff subject or `tenant_admin`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

No bundle holds `eve.manage`. AL-2681 put it in `tenant_administration` for
the Eve human commands; AL-2910 took it out under ADR-0241 ("`tenantAdministrator`
grants zero read or write access to Eve governance state, run summaries, model
policies, or release switches"). The 34 tenant Eve human commands and reads
and the 29 `eve_admin_select` read policies now admit only a verified platform
operator on an aal2 session who holds the administrator flag in the
organization (`tenant_guard.begin_eve_operator_command`,
`authz.caller_is_verified_operator()`), and none checks the capability. Two
other Eve paths never asked for the capability and differ from them: the
platform read `public.platform_eve_history(integer)` runs
`platform.require_operator()` and reads audit rows of no one organization, so
it asks for no administrator assignment (`20261127035000`); the worker
commands of the notification lane and the retention run execute under
`service_role` alone (`docs/security/tenant-guard.md`). The atom stays in the
registry with no holder.

`contributions.retry_crm_post` ("Retry staged gifts and repost contributions
to the CRM") left the registry, `finance_staff` and
`authz.assignment_capabilities` with AL-2681
(`20270185010000_al2681_retire_retry_crm_post_capability.sql`). Twenty CRM is
retired ([ADR-0001](../../adr/0001-asym-postgres-owns-crm-truth-twenty-retired.md)),
and the only actions that asked for it, `retry_staged_gift` and `crm_repost`,
are refused before any write. A stored batch of either is still closed without
claiming its items, behind `contributions.apply_corrections`, which the same
finance staff and tenant administrators hold.

Under [ADR-0245, section 3](../../adr/0245-unified-supporter-portal-and-production-saas-readiness-seams.md),
the starter Finance role and tenant administrators can both prepare and approve
refunds and posted-gift corrections (AL-2983). Under the default policy, one
approver can act directly. When a second person is required, another eligible
person must decide. Refunds still require activation. Only the tenant
administrator holds `contributions.use_provider_actions` and
`contributions.manage_settings`.

AL-1041 added `accounting.view` (open Accounting and read where setup stands)
and `accounting.manage_setup` (start setup for one Legal Entity), with
`20270268113000_al1041_accounting_doorway.sql`. Finance staff and tenant
administrators hold both. Neither gives a right over a gift, a payout, a release
or an external provider, and before AL-1086 neither gave one over a bank fact.
Since AL-3702
(`20270357110000_al3702_accounting_destinations.sql`)
`accounting.manage_setup` also lets them prepare, abandon or approve the books
of a Legal Entity in Asym, and since
`20270357312000_al3702_chart_of_accounts.sql` change the accounts of those books
and record what the board set aside. `accounting.view` reads both.
Since AL-1055 (`20270357311000_al1055_designation_mapping.sql`) it also lets
them choose which Fund those books use for each missionary. Since AL-1047
(`20270357347000_al1047_quickbooks_connection.sql`) it also covers connecting the
one QuickBooks Online company that keeps the books of a Legal Entity, which also
needs a fresh sign-in proof and is switched off. Since AL-1048
(`20270357356000_al1048_xero_connection.sql`) that company can be one Xero
organization instead. It gives no right to send anything to either.
Since AL-1086 (`20270357357500_al1086_bank_evidence.sql`) it also lets them add a
bank account, import or withdraw a bank statement and confirm bank activity by
hand, for any Legal Entity they may act in. That records what a statement or a
person says and never proves it, matches it or posts it. The same people may open
the file of a statement of such a Legal Entity, and each opening is recorded.
Since AL-1081 (`20270357366523_al1081_payout_composition.sql`) it also lets them
read the payouts of such a Legal Entity, the gifts, refunds, disputes and fees each
is made of by Fund, and the bank lines of about the same amount. That reads only,
and never matches a payout to a bank line.
`accounting.view` reads the activity, not the file.

AL-1052 added `accounting.confirm_policy` (confirm how a Legal Entity's gifts
are recorded in its books), with
`20270277030000_al1052_accounting_policy.sql`. The same two subjects hold it.
Confirming also needs a fresh sign-in proof, and it posts nothing. Since AL-3702
(`20270357352690_al3702_donor_terms.sql`) it also lets them decide how gifts
under one set of donor terms are booked, with the same fresh proof and with
nothing posted; `accounting.view` reads those terms and decisions. Since
`20270357366805_al3702_restrictions.sql` that decision also says how the
restriction of those terms ends. Releasing money from a restriction, and
recording why it isn't released, need `accounting.manage_setup`, as an entry by
hand does.

AL-3702 added `accounting.adjust_closed_periods` (record reconciling and
adjusting entries in a soft-closed month of a Legal Entity's books in Asym, and
let a release in) and `accounting.open_closed_periods` (open a hard-closed month
fully instead of back to soft closed), with
`20270357348000_al3702_accounting_periods.sql`. Finance staff and tenant
administrators hold the first, tenant administrators alone the second. Soft
closing and reopening a month need `accounting.manage_setup`, and reopening a
hard-closed one also a fresh sign-in proof.

AL-1063 added `accounting.release` (release checked gifts of one month to a
Legal Entity's books in Asym), with
`20270357352670_al1063_accounting_release.sql`. Finance staff and tenant
administrators hold it. It is apart from viewing, setup and confirming the
rules, and one person releases. It gives no right to post, export or change a
gift. AL-1091 (`20270357366804_al1091_refunds.sql`) also uses this right to
review and release recorded refunds and their returns to the books. It gives
no right to issue a refund.

AL-2147 added `workspace_guide.manage` (write, preview, publish, change and
disable the one starting guide missionaries read under Resources), with
`20270312005000_al2147_starting_guide.sql`. Tenant administrators hold it. A
missionary needs no capability to read the offered guide, only the missionary
role in the same organization.

AL-1134 added `field_accounts.view` (open Field Accounts and read whether they
have started for one Legal Entity), with
`20270313036000_al1134_field_accounts_doorway.sql`. The same two subjects hold
it. It opens the start status only. Each later command, and each view of an
assignment or an account, brings a right of its own (Phase 21, D17 and D19).

AL-1136 added `field_accounts.view_assignments` (read the support assignments
of the Legal Entities the assignment holds, and the currency of their Field
Accounts) and `field_accounts.manage_assignments` (confirm that currency once
for a Legal Entity, and create a support assignment with its Field Account),
with `20270357270000_al1136_support_assignments.sql`. The same two subjects
hold them. Neither moves money, shows an amount or gives anyone access, so
neither asks for a fresh sign-in proof.

AL-1217 added `field_accounts.manage_records` (read how long a Legal Entity's
support and expense records are kept, choose a period its reviewed records
schedule offers, place and release a hold, and record the results that are
due), with `20270357366973_al1217_field_records.sql`. The same two subjects
hold it. It opens no record: the list names each record by what the holder may
already read, and a kind whose own page the holder cannot open shows its name
alone, with no policy and no count. It adds no schedule, deletes nothing and
moves no money.

AL-1218 adds `field_accounts.prepare_opening` to the finance bundle, with
`20270357366974_al1218_opening_manifest.sql`. Its holder can look at everything
that Core holds from before a chosen first day, prepare an opening in which every
Field Account of a Legal Entity in scope stands at zero, and withdraw it again.
AL-1219 uses the same right to compare a prepared opening with the real gifts.
It starts no account, changes no balance and approves nothing. The start
(AL-1221) needs a right of its own.

AL-1221 adds `field_accounts.start` to the finance bundle in
`20270357366982_al1221_start_field_accounts.sql`. Finance can rehearse a
reviewed zero opening for the whole currency and Legal Entity on disposable
data. The same assignment can recover its receipt. This right grants no
production activation, close or publication.

AL-1222 adds `field_accounts.correct_opening` to the finance bundle in
`20270357366983_al1222_opening_corrections.sql`. After a rehearsal start,
Finance can check earlier gifts in scope and record a reviewed correction.
This right grants no start, close, publication or authority over Giving.

AL-1148 adds `field_accounts.close_cycles` to the finance bundle alone. It lets the holder review and close the support cycles of a Legal Entity in scope, read what its closed cycles say, and choose how often cycles close. The choice is for the whole organization, so it also needs every Legal Entity with Field Accounts in scope. Administrators do not get it. Migration `20270357366928_al1148_support_cycle_close.sql` adds the one line to the installed `authz.assignment_capabilities` and leaves the other lines as they are.

AL-1150 adds `field_accounts.view_integrity` and `field_accounts.repair_integrity` to the finance bundle alone. The first lets the holder read what the checks of the Field Accounts found for a Legal Entity in scope. The second lets the holder have a gift that a check found missing counted, once and the way every other gift is counted. Administrators get neither. Migration `20270357366931_al1150_field_account_integrity.sql` adds the two lines to the installed `authz.assignment_capabilities` and leaves the other lines as they are.
AL-1161 adds `field_accounts.manage_publication` to the finance bundle. It lets the holder preview and choose the missionary view for a Legal Entity in scope. It grants no access to any account.

AL-1137 added `field_accounts.manage_people` (record who takes part in a
support assignment, and give or withdraw a missionary's access to it) and
`field_accounts.view_own` (open the support accounts of your own grants). Finance
staff hold the first and missionaries the second. Taking part and having
access are two facts: neither is read from the other. The right opens the missionary's page and a live grant
opens the account; both are needed. Giving and withdrawing access ask for a
fresh sign-in proof, because they change what a person may see; recording who
takes part does not.

Since AL-1144 (`20270357365582_al1144_support_sources.sql`)
`field_accounts.view_assignments` also reads which missionaries and funds count
for each support assignment and which count for none, and
`field_accounts.manage_assignments` also sets that. A protected worker shows by
public name only. Neither shows an amount or changes a gift.

AL-1184 added five expense capabilities with
`20270357366768_al1184_expense_program.sql`. `expenses.manage_program` opens a
Legal Entity's expense setup and is needed for every change to it. Turning the
program on or replacing its setup also needs `expenses.activate_program` and
`expenses.assign_reviewer`; turning it off or dropping a start that is still to
come needs `expenses.cancel_program`. `expenses.review` lets a person be the
one named. Finance staff hold all five; a tenant administrator without the
finance sub-role holds none.
The setup shows no amount, moves no money and gives nobody access, so it asks
for no fresh sign-in proof.

AL-1184 then added `expenses.submit_own` with
`20270357366850_al1184_expense_claims.sql`. Missionaries hold it. It saves,
sends and puts away the person's own expenses. Each needs a live place on the
Support Assignment and a live grant for it as well, so the right alone shows
nothing. `expenses.review` now also reads the expenses that were sent, for the
Legal Entities in scope. Nothing here moves money.

Since AL-1192 (`20270357366851_al1192_expense_decisions.sql`) `expenses.review`
also decides: approve, ask for information or decline. It works only for the
person the expense was sent to, never for the one who claims it, and both are
checked again at the decision. An approval records what the organization owes;
it pays nothing.

Since AL-1195 (`20270357366857_al1195_expense_card_findings.sql`) the same person
can also record how much of a sent expense the organization's card paid. That
part is then never owed to the claimant: a later version may claim only the
rest.

AL-1212 added `expenses.reimburse` with
`20270357366854_al1212_claim_payment.sql`. Finance staff hold it. It opens the
amounts owed for approved expenses in the Legal Entities in scope, prepares and
downloads a package of them, hands it over for a payment outside Asym, and
records what finance knows about payments and returns. The right to approve
doesn't include it, and nobody uses it for their own expense. Nothing here moves
money.

AL-2145 added `workspace_resources.manage` (prepare, publish, correct and
withdraw the resources in the organization's library), with
`20270357296000_al2145_resource_library.sql`. Tenant administrators hold it. A
missionary needs no capability to find or open a published resource, only the
missionary role in the same organization.

AL-1806 added `system_messages.reply.manage` (confirm a mailbox outside Asym
with a code, and test an address whose mail arrives in Asym), with
`20270357366825_al1806_reply_mailboxes.sql` and
`20270357366827_al1806_reply_route_checks.sql`. A tenant administrator holds it. The
commands that use it ask again whether the caller is a tenant administrator, so
the key alone, given to somebody else later, opens nothing. It changes neither
an address nor where mail goes.

AL-2548 added the seven Data Tools keys: `imports.view`, `imports.prepare`,
`imports.run`, `imports.replace_values`, `imports.clear_values`,
`imports.reverse` and `imports.switch`. No bundle, role or default subject holds
them, so nobody gains anything today. Phase 12's Data Tools module will grant
them, one at a time or by level:

| Level  | Keys it adds                                                                             |
| ------ | ---------------------------------------------------------------------------------------- |
| View   | `imports.view`                                                                           |
| Manage | `imports.prepare`, `imports.run`                                                         |
| Admin  | `imports.replace_values`, `imports.clear_values`, `imports.reverse` and `imports.switch` |

The four Admin keys are sensitive and never sit on View or Manage. Data Tools
asks one place,
`packages/api/src/admin/imports-migration/data-tools-access.ts`. It answers for
one organization at that moment and refuses everyone until Phase 12 delivers the
module. `imports.commit` is not a Data Tools key: it stays the tenant
administrator's key for the older import screen. The database enforces the
[Data Tools command checks](../function-execute-grants/al-2543-import-rights.md)
on the selected assignment, including a fresh check at each worker chunk.

Each staff sub-role has a bundle of its own (audit B05), so narrowing one
sub-role is an edit to its bundle. Mobilizer and hr hold the same atoms today:
the plan names none that distinguishes them. `donor_care`, `finance_staff` and
`finance_approver` stay as building blocks with stable keys; no subject holds
them directly.

## Default subjects

`GrantSubjectKey` is closed and derived from `MembershipRole` and
`StaffSubrole`, so adding a subrole fails `tsc` until it gets a row here.
`tenant_admin` is a named grant subject, not a membership role: the
tenant-administrator flag on a staff membership reaches the registry as this
grant (plan 5.1). `platform_admin` is retired with `super_admin` (AL-2675).

| Subject             | Default bundles                                                                     |
| ------------------- | ----------------------------------------------------------------------------------- |
| `member:donor`      | none                                                                                |
| `member:missionary` | `missionary_partners`, `missionary_support`                                         |
| `staff:finance`     | `staff_base`, `staff_finance`                                                       |
| `staff:mobilizer`   | `staff_base`, `staff_mobilizer`                                                     |
| `staff:development` | `staff_base`, `staff_development`                                                   |
| `staff:hr`          | `staff_base`, `staff_hr`                                                            |
| `staff:member_care` | `staff_base`, `staff_member_care`                                                   |
| `tenant_admin`      | `staff_base`, `contribution_admin`, `permissions_proposer`, `tenant_administration` |

A request acts under one membership row: its sub-role's bundles and, when the
row carries the flag, `tenant_admin`'s. `resolveAssignmentCapabilities` builds
that context from a selected assignment.

Four-eyes: a proposer never holds approve. `tenant_admin` can propose widenings
and no subject can approve them until Phase 12 issues an approver grant. No
member or staff subject holds a `permissions.*` atom.

A staff assignment with no subrole resolves to `donor_care` only, which is
today's behavior. This is code-only: it is not a grant subject and has no
seeding row.

## Resolver contract

`resolveEffectiveCapabilities(context, tenantOverrides?)` takes one
`SelectedGrantContext` `{ tenantId, sources }`. Sources are at most one
`assignment` (`assignmentId`, `tenantId`, `role`, `staffRole`, `isActive`) plus
any `named` grants (`grantId`, `tenantId`, `subject`, `active`). It has no slot
for `AuthenticatedContext`, other memberships or a profile role, so hats never
union. An assignment maps to its subject by Record lookup, never by comparing
role names.

It reads the context and each source's fields once into plain copies,
validates everything before unioning, then returns the sorted, de-duplicated,
frozen union of the sources' default bundles. On bad input it throws
`CapabilityResolutionError`. Its message is the code, and its only own
enumerable fields are `code` and `name` (the constant class name):

| Code                       | When                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------ |
| `tenant_overrides_dormant` | `tenantOverrides` is anything but `undefined`                                        |
| `missing_context`          | no context, empty tenant id, non-array sources or an unknown source kind             |
| `foreign_tenant`           | a source's tenant differs from the context's (checked before revocation)             |
| `inactive_source`          | an assignment or named grant is not active                                           |
| `multiple_assignments`     | more than one assignment source                                                      |
| `unknown_subject`          | an unknown role, subrole or named subject, or a subrole that is not null or a string |

Suspension has no state of its own. A suspended assignment or grant is issued
with `isActive: false` (assignment) or `active: false` (named grant), never
omitted. Any inactive source fails the whole context with `inactive_source`.

The registry, bundle and default-bundle tables are deep-frozen at module load.

## Dormant overrides

`tenantOverrides` is typed `DormantTenantOverrides = undefined`. Omitting it or
passing `undefined` yields exactly the platform defaults; any other value fails
`tsc` and throws at runtime. This is not the #1954 field-policy
`tenantOverrides` used by projection; the two seams only share a name.

## Seeding rows

`capabilityRegistryRows()` is pure and deterministic. It returns `capabilities`
(`key`, `label`, `description`, `domain`, `source`, sorted by key) and
`roleGrants` (`subject`, `capability`, flattened from the defaults, unique,
sorted by subject then capability). This is the 1:1 shape #671 seeds into
`permission_capabilities` and `role_capability_grants`, and #497's `/minimum`
read model.

## Known unregistered strings (OQ4)

These capability-shaped strings stay outside the registry for now; #2285's
baseline covers their role checks:

- `ai.settings.manage`: a store-backed Eve grant.
- `automation:manage`: the automation permission.
- `finance:manage_contributions`: the legacy contribution permission.

## Hand-offs

- #2282 (#667(a)): makes `resolveEffectiveCapabilities` its private union step,
  wraps it in the PDP, extends `CapabilityMeta` and the error codes additively,
  adds the `./capabilities` export and creates this folder's `README.md`.
- #671: generates the capability tables from `capabilityRegistryRows()`.
- #497: renders `/minimum` from the same rows.
- #498: enforces `permissions.approve_widening` through #667's
  `assertCapability`, including the self-approval check.
- #2284 sources `tenant_admin`: since AL-2675 it is the flag on a staff
  membership. #2281 was to source `platform_admin` grants; that subject is
  retired, and WP10 adds the operator's read-only support-grant bundle.
