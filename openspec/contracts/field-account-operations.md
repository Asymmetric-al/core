# field-account-operations normative contract clauses

A section is binding only when the matching requirement unconditionally references
it. A proposed or historical section does not become accepted by residing here.
The reference, requirement identity, scenarios, and normal source-authority rules
form one contract. Preserve all clauses; see openspec/contracts/README.md.

<!-- prettier-ignore-start -->

<a id="contract-0791bd1163be6d9102b6"></a>

## D24 Expense Collaboration Uses Each Helper's Own Identity And Exact Claim Scope

<!-- BEGIN CONTRACT {"id":"0791bd1163be6d9102b6","name":"D24 Expense Collaboration Uses Each Helper's Own Identity And Exact Claim Scope"} -->

Phase 21 MUST support an optional, Tenant-controlled **Expense Collaboration
Assignment Version** bound to one exact claimant, helper Party and verified
principal, stable claim, item/split/purpose/evidence scope, interval, and
Evidence Access Projection. The assignment records responsibility and a
code-owned `prepare_only` or separately enabled
`prepare_and_submit_confirmed` ceiling; Phase 12 MUST remain the sole PDP.

Invitation acceptance MUST be separate, single-use, expiring, and
authority-free until the intended verified principal accepts it. A helper MUST
remain signed in as themselves and MUST NOT impersonate the claimant, see the
whole account, select reviewers, self-approve, delegate transitively, or gain
payment, payroll, Field Account, or accounting authority. Submission by a
helper MUST require an immutable authenticated Claimant Confirmation or
qualified external attestation covering the complete unchanged Claim Version
and evidence-link set. Private evidence retrieval MUST be current-authorized,
server-mediated, non-cacheable, and non-reusable.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-118404abe5a859f46f6b"></a>

## D4 Compensation Funding Reserves Capacity While External Payroll Retains Authority

<!-- BEGIN CONTRACT {"id":"118404abe5a859f46f6b","name":"D4 Compensation Funding Reserves Capacity While External Payroll Retains Authority"} -->

The system MUST keep Engagement Authority, Compensation Funding Plan,
cycle-specific Proposal, immutable Funding Decision, Field Account Funding
Coverage, handoff, external result, payment evidence, Field Account effect, and
accounting truth separate. Supported Plan methods MUST be `Finance enters each
cycle`, `Fixed approved target`, and `Up to approved maximum`.

One current non-superseded Compensation Funding Decision lineage MAY exist for
an exact worker/payee, Engagement Authority lineage, Field Account/currency,
and half-open Compensation Funding Period. The Decision MUST conserve exact
Field Account funding, separately identified organization funding, and
unresolved amount. Its Funding Coverage reserves capacity but MUST NOT create a
debit, wage, liability, payroll approval, or payment. Effect fulfillment MUST
atomically replace reservation subtraction; a remainder MAY be released only
with proof that it was never executable or was exactly cancelled.

Every approved Decision MUST produce one immutable artifact-always
Compensation Handoff Package and exactly one executable lane: artifact
fulfillment, one certified provider draft/input, or one separately certified
Phase 20 source handoff. The selected Compensation Effect Recognition Policy
MUST admit only a qualified finalized External Compensation Result or the
separately certified exact-payment alternative. Asym MUST NOT classify workers,
calculate payroll/tax, submit payroll, move money, or infer payment.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-165f5a9b78d7664a3f17"></a>

## D2 Rail-qualified Admission Alone Advances Positive Support

<!-- BEGIN CONTRACT {"id":"165f5a9b78d7664a3f17","name":"D2 Rail-qualified Admission Alone Advances Positive Support"} -->

The system MUST credit a Field Account immediately upon an exact approved Phase 13 money-designation posting or finalized D21 Realized Support Basis, show reversals clearly as Gift reversals, and notify authorized missionaries in-app and by Resend email.

The system MUST append an immutable Gross Support Allocation crediting the live
Field Account balance immediately upon an exact approved Phase 13
money-designation posting (card/wallet payment succeeded, ACH payment
cleared/succeeded, or Finance-posted Phase 15 offline gift batch) or one exact
source-final D21 Realized Support Basis. An original noncash gift, FMV,
appraisal, estimate, or unposted/processing source (including ACH `processing`)
MUST NOT credit the monetary Field Account balance.

Optional source-family readiness evidence (provider settlement, offline deposit
outcome, or bank match) MAY inform Finance review, period tie-out, and Support
Cycle Close locking under a prospective Support Allocation Readiness Policy,
using `ready_for_close`, `waiting_for_evidence`, `needs_finance_review`, or
`blocked_by_integrity` in Finance's Support Close Readiness Projection, without
withholding approved gifts from the missionary's live balance.

Known refunds, ACH returns, chargebacks, NSF/bounced-check events, voids,
write-offs, and other adverse corrections MUST append immediately as clearly
labeled **Gift reversal** or correction occurrences reducing the live balance
transparently without erasing the original gift, and MUST NOT be suppressed by
tenant policy or provider outage. Redesignations and internal reallocations
MUST commit as complete atomic groups.

Authorized missionaries MUST be notified **in-app and by email (via Resend)** by
default for both approved gifts and **Gift reversals** through the Phase 17/6
governed notification spine. Notifications MUST default to immediate delivery
with a simple missionary preference to switch email delivery to a daily summary
or in-app only, and multiple approved gifts posted together in one offline
check/gift batch MUST group into one email rather than sending one email per
gift.

Missionary source status detail MUST remain quiet by default while material
adverse outcomes (`Gift reversal` â€” `Partially refunded`, `Refunded`,
`Returned`, `Reversed`, or `Corrected`) remain clearly visible. When an
authorized user opens detail, the privacy-safe projection MUST use only the
source-supported plain-language states `Recorded`, `Processing`, `Received`,
`Not received`, `Partially refunded`, `Refunded`, `Returned`, `Corrected`,
`Reversed`, or `Under review`. `Declined` MAY appear only as optional attempt
detail when the source proves that exact outcome. `Received` means only that
the authoritative source currently records receipt by the organization; it MUST
NOT imply irrevocability, worker ownership, withdrawal authority, payroll, or
payment. Privacy filtering MUST occur before enumeration, counts, totals,
pagination, notification, export, cache, or realtime signal, and raw provider
reasons and identifiers MUST remain staff-only.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-292d65f99bf14ca32a5c"></a>

## D9 Support Planning And Workspace Publication Are Optional And Purpose-separated

<!-- BEGIN CONTRACT {"id":"292d65f99bf14ca32a5c","name":"D9 Support Planning And Workspace Publication Are Optional And Purpose-separated"} -->

Every exact Tenant, Legal Entity, Support Assignment, purpose, and currency
scope MUST default to `Support planning not managed in Asym`. Not managed,
absent, hidden, unauthorized, stale, missing, and numeric zero MUST remain
different states.

An Approved Support Plan Version MUST be immutable, prospective,
nonoverlapping, same-currency, and organization-approved. It MAY define bounded
recurring and dated needs and one optional diagnostic reserve target. Phase 13
and Phase 21 activity, Phase 16 commitments, live Field Account Balances, D4
compensation, and Phase 28 goals MUST remain independent.

Balance Coverage and Reserve Position MUST use the exact compatible Planning
Coverage Base derived from the live Field Account Balance (minus still-active
non-reusable funding or reallocation coverage) and MUST return absent or `Not
calculated` when a required input is missing. Commitment Forecast MUST remain a
separate optional comparison. One prospective Support Workspace Publication
Profile Version MUST select from the finite authorized modules and MUST NOT
widen access, change a formula, create source truth, or authorize external feed
delivery.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-297804c79ec94d32a0a5"></a>

## D8 Missionary Support Feed Projection Is Scoped No-gap And Read-only

<!-- BEGIN CONTRACT {"id":"297804c79ec94d32a0a5","name":"D8 Missionary Support Feed Projection Is Scoped No-gap And Read-only"} -->

Phase 21 MUST expose one versioned source-projection contract containing only
the privacy-safe Missionary Support Activity Projection and separately
through-dated per-currency Support Balances Projection. Phase 31 alone MUST
compose the disposable, rebuildable Missionary Support Feed Projection and MUST
remain the owner of subscriptions, destination authorization, provider
mappings, snapshot/change transport, cursors, and removal delivery.

Each exact recipient and Missionary Support Feed Subject pair MUST have an
independent destination-scoped pseudonym, subscription, cursor, and identifier
namespace. Snapshot creation MUST bind one immutable Coverage Manifest and an
atomic `snapshot_through` cut. Snapshot page cursors MUST remain distinct from
the terminal monotonic change cursor. Change delivery MUST be at-least-once,
idempotent by a subscription-scoped delivery event ID, and preserve complete
atomic groups. Any source occurrence identifier MUST remain internal or be
replaced with a recipient-scoped pseudonym; no source-global correlation key
may leave Asym. Consumers MUST deduplicate by delivery event ID and advance by
the recipient/installation-scoped entity reference plus monotonic entity
version, never by timestamp.

Current authorization and privacy filtering MUST occur before enumeration,
counts, arithmetic, pagination, caching, hints, or diagnostics. The feed MUST
NOT expose raw tables, bidirectional writes, stable hidden Party identities,
authoritative converted totals, or availability/payment/accounting claims.
The feed capability MUST be tenant-off-by-default. While off, it MUST create no
subscription, destination grant, snapshot, cursor, provider mapping, egress,
notification, navigation, count, search result, or API/DOM feature signal.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-2ba93a5019d50e0c345f"></a>

## D7 Compensation Adapters Are Provider-specific Capability-honest And Ambiguity-safe

<!-- BEGIN CONTRACT {"id":"2ba93a5019d50e0c345f","name":"D7 Compensation Adapters Are Provider-specific Capability-honest And Ambiguity-safe"} -->

Every Compensation Handoff Adapter and Delivery Profile MUST pin exact Tenant,
Legal Entity, provider organization, provider product, country, environment,
external provider participant/payee reference, currency, pay cycle, component
mapping, operation, and current production certification. The launch portfolio
MUST preserve the ratified distinctions among Gusto Employee Payroll Draft,
ADP Workforce Now Pay Data Input, Xero Payroll AU/NZ draft input, and
QuickBooks Workforce/Xero Payroll UK readback-and-artifact lanes. Launch MUST
remain incomplete until at least two distinct direct-write adapters hold
current production authorization and certification.

A Provider Draft Operation MUST preserve exact attempt, concurrency, request,
response, readback, drift, and per-unit coverage evidence. Each covered unit
MUST resolve only as `confirmed_updated`, `proven_not_updated`, or
`outcome_unknown`. Only proved non-updates MAY enter a residual successor;
confirmed or unknown units MUST NOT be resent or moved to another lane.

Adapters MUST NOT calculate, approve, submit, post, pay, initiate contractor
payment, write QBO/Xero Accounting objects, or substitute an adjacent provider
object for the certified operation.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-3f6d7e1395a15ace7520"></a>

## D6 Every Field Account Has One Immutable Currency And Cross-currency Admission Is Proved

<!-- BEGIN CONTRACT {"id":"3f6d7e1395a15ace7520","name":"D6 Every Field Account Has One Immutable Currency And Cross-currency Admission Is Proved"} -->

Each Field Account MUST belong to one Tenant, Legal Entity, Support Assignment,
and immutable ISO currency. Sibling currencies MUST be separate Field Accounts;
their grouping is presentation only. Entries, assessments, reservations,
capacity, closes, corrections, statements, reallocations, and retirement MUST
remain independently exact per currency. The system MUST NOT expose an
authoritative converted balance or mixed-currency capacity.

Each Legal Entity MUST have one prospective Default Field Account Currency
Version, but that default MUST affect only future suggestions and display
order. A new currency/source family MUST require one prospective Field Account
Currency Activation Version with exact organization-controlled source proof.

When source and target Field Account currencies differ, the system MUST create
one immutable Support Currency Allocation Manifest covering the complete
effective source line set, exact target basis, external conversion evidence,
rate direction where exposed, observed costs, deterministic largest-remainder
allocation, rounding/residual, and unique source/target conservation. It MUST
NOT query or infer an exchange rate or default it to `1.0`.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-450caf5be578bdcae2e6"></a>

## D10 Expense Truth Is Claim-level And AI Remains Suggestion-only

<!-- BEGIN CONTRACT {"id":"450caf5be578bdcae2e6","name":"D10 Expense Truth Is Claim-level And AI Remains Suggestion-only"} -->

The system MUST model one logical Expense Claim with immutable material Claim
Versions whose exact signed item/split coverage conserves the claim amount in
each ISO currency. An Expense Report Submission MUST be an immutable review
envelope over exact Claim Versions and MUST NOT become approval, obligation,
funding, payment, or accounting authority.

Each claim item/split MUST receive exactly one D10/D13 disposition:
`approved`, `needs_information`, `rejected`, or `excluded`. Only terminal,
nonoverlapping approved coverage MAY create an immutable Approved Expense
Snapshot or supplement. Later material change MUST create a linked successor
and MUST NOT rewrite previously approved or handed-off coverage.

Receipt Evidence Assets MUST remain private and link to claims/items only
through immutable exact coverage. Tenant AI MUST use separate AI Provider
Connections, write-only encrypted Credential Revisions, prospective purpose-
specific Capability Binding Versions, minimum-data Egress Manifests,
idempotent Invocation Evidence, and non-authoritative Suggestion Versions.
AI/OCR/matching MUST NOT mutate claim, approval, publication, payment, Field
Account, or accounting truth without explicit authorized human confirmation.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-471aa029b8eb6b804c1d"></a>

## D28 Cumulative Travel Admission Requires Exact Opening And Continuing Source Coverage

<!-- BEGIN CONTRACT {"id":"471aa029b8eb6b804c1d","name":"D28 Cumulative Travel Admission Requires Exact Opening And Continuing Source Coverage"} -->

Before first native use of an exact D18 cumulative pool or indivisible
source-defined group, `FieldAccountOperationsService` MUST admit one stable
**Travel Allowance Capacity Key Contract**, one immutable **Travel Allowance
Cumulative Admission**, and one content-addressed **Travel Allowance Cumulative
Admission Manifest**. The Admission and manifest MUST prove both a native
opening state from exactly `clean_boundary_zero` or
`opening_cumulative_state`, and a continuing-source
proof from exactly `asym_source_complete` or `authoritative_feed_complete`, over
one exact half-open D13/D18 authority boundary. The operating lane MUST be
separately explicit as `native_calculation` or `external_calculation_lane`;
`external_at_boundary` MUST select `external_calculation_lane`, MUST NOT qualify
as native-admission proof, and MUST create no Travel Allowance Cumulative
Admission. A later native transition MUST prove a new clean-zero or exact
opening-state boundary plus continuing-source completeness.

The default MUST start at the next complete source-defined policy period.
Proved zero MUST be affirmative evidence; missing MUST never become zero. Pool
succession MUST explicitly continue an existing pool or create a new pool, and
profile/source/version churn MUST NOT silently reset cumulative use. Admission
and first allocation MUST be source-group-atomic, semantically idempotent,
CAS-guarded, and finally reauthorized. Uncertain, externally changing, or
unsupported pools MUST remain usable through D18's exact external-calculation
lane until both opening and continuing completeness are proved.

A late predecessor fact MUST append an Opening Cumulative State correction and
recompute only the affected suffix or indivisible group. It MUST NOT mutate
history or create claim, approval, Field Account, obligation, reimbursement,
payment, payroll/tax, statement, accounting, posting, or reconciliation truth.
D27 MAY reference the current D28 admission proof only for the selected optional
D18 native cumulative-calculation binding. D27 MUST NOT create, edit, waive,
reinterpret, or repair D28 truth; an incomplete D28 pool MUST NOT gate safe Core
Field Accounts or reopen D17's Operational Cutover. Phase 30 MAY accelerate
private bulk preparation but MUST NOT define Capacity Key or source meaning,
create the Admission, or activate native calculation.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-50cc34fc30e8bda7b98f"></a>

## D16 Advances And Claimant Repayments Preserve Purpose-Separated Truth

<!-- BEGIN CONTRACT {"id":"50cc34fc30e8bda7b98f","name":"D16 Advances And Claimant Repayments Preserve Purpose-Separated Truth"} -->

`FieldAccountOperationsService` MUST support independently optional,
Tenant- and Legal-Entity-scoped **Expense Advance Policy Versions** and
**Claimant Repayment Policy Versions**. Advance authorization, source-qualified
issuance, claimant-use readiness, application to approved expenses, a
Reimbursement Obligation, a repayment decision, a return request, and an exact
Claimant Repayment Occurrence MUST remain separate immutable facts.
Both policy families MUST be prospectively off by default and independently
activatable. While a family is off, its commands MUST fail closed and its
navigation, forms, counts, API fields, DOM nodes, notifications, search results,
reports, and empty states MUST be absent rather than displayed as zero or
disabled workflow.

Every source-qualified Claimant Repayment Occurrence MUST carry exactly one
immutable source-owned `return_family`: `cash_claimant_return` or
`expense_advance_return`. The family MUST NOT be inferred from amount sign,
predecessor type, Repayment Requirement, memo, account, or a downstream posting
recipe. Both return families MUST preserve the exact Claimant Repayment
Occurrence root, complete Claimant Repayment Coverage, and typed residual. An
`expense_advance_return` MUST additionally preserve the exact Expense Advance
Issuance Occurrence root and exact unused-advance coverage being returned. A
cause-linked correction of either return MUST name the predecessor return
family, source identity/version, and exact corrected coverage and MUST NOT retag
it in place. A genuine family reclassification requires an append-only
correction of the original plus a new non-overlapping occurrence with the
correct explicit family.

Independently of those optional policy families,
`FieldAccountOperationsService` MUST support one core, Approved-Expense-
Snapshot-rooted **Expense Settlement Determination** for claimant-reimbursable
coverage. That command MAY create the remaining Reimbursement Obligation, typed
residuals, and separately tenant-authorized Field Account Funding Coverage. If
the advance policy is off or no readiness-qualified issuance applies, its
Advance Application partition MUST be zero and no advance-specific fact may be
created. If the repayment policy is off, no repayment-specific fact may be
created.

D10/D13 MUST own the claim, policy decision, Approved Expense Snapshot, and
approved coverage. The core D16 settlement MUST own establishment and
append-only qualified succession or correction of the exact remaining
Reimbursement Obligation record when independently applicable policy or law
supports an amount owed; it MUST NOT claim to create or adjudicate legal
liability. D15 MUST consume that record without changing it.

Phase 21 MUST expose the exact typed, versioned D16 source fact and predecessor
coverage without choosing an accounting lane. The Phase 20 boundary alone MAY
derive its closed admission discriminator mapping: Expense Advance Issuance
Occurrence to `phase21_d16.expense_advance_issuance@1`; a separately certified
Expense Advance Application accounting effect to
`phase21_d16.expense_advance_application_effect@1`; a Claimant Repayment
Occurrence explicitly typed `cash_claimant_return` to
`phase21_d16.cash_claimant_return@1`; a Claimant Repayment Occurrence explicitly
typed `expense_advance_return` to `phase21_d16.expense_advance_return@1`; and a
cause-linked correction to `phase21_d16.cause_linked_correction@1`. The
correction mapping MUST preserve the admitted predecessor's exact discriminator,
source identity/version, return family where applicable, and corrected
coverage. Unknown, unversioned, incomplete, or multiply mapped sources MUST
fail closed. The mapping MUST NOT make Phase 21 an accounting owner or imply
posting, reconciliation, payment, or Field Account effect.

One serializable **Expense Settlement Determination** MUST conserve exact
same-currency Approved Expense Snapshot coverage among non-overlapping Advance
Applications, Reimbursement Obligation, typed residuals, and separately
authorized Field Account Funding Coverage. A `request_external_return`
disposition MAY create an operational **Claimant Repayment Requirement**, but it
MUST NOT be described as adjudicated debt or prove money returned. Phase 21 MUST
NOT move money, collect funds, perform payroll deduction or setoff, maintain one
mutable claimant balance, or infer repayment from QBO/Xero or bank state.

Mandatory adverse corrections MUST NOT be discarded, capped, or deferred merely
to preserve a nonnegative display. When full source-correct correction exceeds
current capacity, D11 MUST append it and expose the resulting visible deficit
while containing affected new positive or discretionary use; this is not a
generic permission for ordinary activity to create a deficit.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-66808207b63cfa6a8a8d"></a>

## D17 Field Accounts Start From One Reconciled Opening Position And One Operational Cutover

<!-- BEGIN CONTRACT {"id":"66808207b63cfa6a8a8d","name":"D17 Field Accounts Start From One Reconciled Opening Position And One Operational Cutover"} -->

`FieldAccountOperationsService` MUST establish initial Field Account authority
through one finance-authorized, per-Field-Account and per-ISO-currency immutable
**Opening Position** over a complete Tenant x Legal Entity x currency cohort.
One precedence-explicit **Opening Source Package** and complete **Opening Coverage
Manifest** MUST place every pre-cutover source fact into exactly one
non-overlapping disposition from the closed catalog `exact_history`,
`opening_residual`, `reference_only`, `intentional_exclusion`, or `unresolved`,
so certified exact history plus the residual Opening Position equals the
reconciled boundary position. `unresolved` MUST block the complete cohort;
`intentional_exclusion` MUST prove the fact is non-balance-bearing; and
`reference_only` MUST remain privacy-filtered and structurally unable to affect
financial, communication, document, provider, or CRM truth.

Certified exact history MUST be deterministically ordered, preserve each atomic
pair or source-conserving group wholly in one compatible disposition, and remain
nonnegative at every per-Field-Account prefix. A zero residual MUST be manifest
coverage only. A legacy negative position MUST NOT become an Opening Position,
be clamped to zero, or receive a plug; it MUST remain cohort-blocking unless an
already source-authoritative external-obligation or lifecycle-disposition owner
proves its exact resolution. A negative source amount MUST NOT use D5 unless an
actual exit or charitable-succession cause independently qualifies.

Preparation MUST remain private, chunked, resumable, non-authoritative, and
side-effect-dark. One short CAS-guarded **Operational Cutover** at an exact
source-family half-open boundary MUST reprove actor, authority, source, cohort,
mapping, control totals, in-flight work, and manifest immediately before
activation. D17 MUST NOT become a recurring import, balance adjustment, dual
write, destructive rollback, whole-history replay, or QBO/Xero balance
authority. Late predecessor facts MUST use an append-only Opening Position
Correction and the normal later-close path.

Evidence-bearing opening preparation MUST remain unavailable until the certified
Phase 29 private-byte identity, storage/access, malware-hygiene, and audit seam
and Phase 30 import-session transport/staging seam exist or are explicitly
pulled forward under their owning contracts. Phase 29 MUST NOT define opening
meaning or admission, and Phase 30 MUST NOT reconcile, authorize, or activate a
cohort. Their absence MUST block only the dependent D17 activation path, not
already safe unrelated Phase 21 capabilities.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-6bce1a3eb735d87452cc"></a>

## D19 Support Assignments Separate Participation Access Responsibility And Notifications

<!-- BEGIN CONTRACT {"id":"6bce1a3eb735d87452cc","name":"D19 Support Assignments Separate Participation Access Responsibility And Notifications"} -->

One immutable, organization-controlled **Support Assignment** MUST be the
canonical Tenant- and Legal-Entity-scoped Field Account subject, with at most
one Field Account per Support Assignment and ISO currency. A Support Assignment
MAY have zero, one, or several independently identified participants; one Party
MAY participate in several assignments. Participant identity or count MUST NOT
enter Field Account identity or arithmetic.

**Support Assignment Participant Membership**, Phase 12 principal-bound
Workspace Access, source-owned operational responsibility, and recipient-scoped
Support Workspace Notification Preference Versions MUST remain independently
authoritative and effective-dated. Each person MUST use their own verified
principal. Relationship, marriage, household, team, leadership, membership,
notification, or prior access MUST NOT imply another permission.

Every `FieldAccountOperationsService` read or command MUST use the sole Phase 12
PDP, complete same-scope keys, and forced coarse RLS as defense in depth.
Authorization MUST be rechecked before enumeration and consequential commit;
revocation MUST deny future reads, cache eligibility, queued notification
eligibility, and delivery before disclosure.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-77c72c24a7c8c162afcf"></a>

## D3 Administrative Assessments Use One Prospective Non-stacking Profile

<!-- BEGIN CONTRACT {"id":"77c72c24a7c8c162afcf","name":"D3 Administrative Assessments Use One Prospective Non-stacking Profile"} -->

Every Tenant and Legal Entity MUST begin with an explicit immutable
`No administrative assessment` profile. Missing or corrupt baseline
configuration MUST be an integrity failure and MUST NOT silently resolve to
zero or another profile.

The product MUST support only the bounded ratified assessment methods and MUST
resolve exactly one winning Administrative Assessment Profile for an exact
Field Account and source occurrence. Specificity MUST be: exact Field Account;
explicit worker-classification plus lifecycle-stage combination; one
nonconflicting single axis; then Legal Entity/currency default. Equal-rank
single-axis assignments selecting different profiles MUST emit the typed cause
`assessment_profile_resolution_conflict`. D2's Support Close Readiness
Projection alone MUST map that cause to `blocked_by_integrity`; D11 alone MUST
own any durable exception case. Profiles and source-family treatments MUST
replace, not stack with, one another.

Assessment Periods MUST be monthly and per currency independently of Support
Cycle cadence. Percentage components MUST be rounded once in currency minor
units. A minimum/cap profile MUST calculate
`monthly_target = min(max(raw_percentage_total, minimum_or_zero), cap_or_infinity)`
and publish the difference as one period adjustment. Fixed, service, minimum,
cap, and source-linked components MUST remain separately typed. Corrections
MUST use original source/period coverage and append rather than mutate.

The first successfully committed Support Cycle Close in strict contiguous close
order whose exact through boundary reaches or passes an Assessment Period end
MUST own that period's initial Determination. The Determination MUST total only
source-linked percentage effects whose underlying Gross Support Allocations are
credited to the live Field Account balance under D2 and whose
source-effective instant falls within the exact half-open
`[period_start, period_end)` interval. Its captured ingestion boundary MUST
prove which facts were available. The Determination MUST exclude every
unposted, processing, or unqualified fact and MUST NOT widen the Assessment Period,
including when a delayed or consolidated close has captured next-period facts.
A close MUST use compare-and-swap against the immediately preceding committed
boundary; no later-boundary candidate may commit while an earlier boundary is
open. Exactly one initial Determination MAY exist for the complete Tenant,
Legal Entity, Field Account/assignment scope, currency, and Assessment Period
key. The Determination MUST record the one resolved Profile Version, but Profile
Version MUST NOT partition uniqueness. Semantic idempotency, the same-scope
unique constraint, and compare-and-swap MUST make owner-close retry an exact
replay and MUST prevent any concurrent or later close from creating a second
determination. A delayed or consolidated close qualifies only when its manifest
proves it is the next contiguous boundary and completely covers the intervening
interval. Later-qualified in-period source facts MUST remeasure through
append-only successors without widening or rewriting the original
Determination.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-77cd5cfeb49f60f5f709"></a>

## D26 Records Schedules And Tenant Custody Exports Are Purpose-Owned Exact And Portable

<!-- BEGIN CONTRACT {"id":"77cd5cfeb49f60f5f709","name":"D26 Records Schedules And Tenant Custody Exports Are Purpose-Owned Exact And Portable"} -->

Phase 21 MUST use immutable, source-purpose-, record-family-, jurisdiction-,
Legal-Entity-, and relationship-where-material-scoped **Records Schedule
Contracts** with one safe default and bounded prospective tenant bindings.
Phase 29 MUST own private-byte custody for Phase-21-owned evidence and D26 export
packages, including staging, holds, disposal execution, backup/restore
suppression, and authorized delivery. Independently owned artifacts, including
Phase 18 generated-document bytes, MUST retain their owner-domain access,
retention, hold, and disposal authority and enter a D26 package only through
authorized reference or retrieval. Export rights MUST be evaluated from current
Phase 3/10/12 authority on every request.

Every authorized tenant MUST be able to repeatedly create contextual view or
record copies and one source-watermarked, manifest-complete open-format archive
per Legal Entity. Canonical JSONL, spreadsheet-safe CSV, accessible PDF/HTML,
authorized originals, relationships, policy/service-document versions,
deterministic parts, and integrity digests MUST be supported. Every selected
record MUST receive one truthful Coverage Manifest disposition. Download,
print, tenant external-copy assertion, verified destination transfer, Asym
retention, hold, termination, staged-byte expiry, and copy-specific disposal
MUST remain independent.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-7966c78ed5fed6f9a529"></a>

## D12 Support Statements Derive Only From Immutable Close Facts

<!-- BEGIN CONTRACT {"id":"7966c78ed5fed6f9a529","name":"D12 Support Statements Derive Only From Immutable Close Facts"} -->

One D11 Support Cycle Close and its Support Cycle Integrity Manifest MUST be the
sole Field Account statement-facts authority. After close, Phase 21 MUST emit
one durable source occurrence and deterministically produce the exact approved
data view consumed by Phase 18 purpose
`field_account.support_statement@1`. The close transaction MUST NOT render,
store, notify, email, or call an external provider.

Statement publication MUST be prospective through the existing D9 Support
Workspace Publication Profile, with no per-cycle publish approval or routine
staff action. Each statement MUST remain scoped to one exact Field Account,
Support Cycle, and ISO currency, with the actual cycle cadence and through
date. It MUST NOT contain a converted grand total or imply ownership,
availability, payroll, payment, accounting, tax, or bank truth.
Every missionary-facing statement MUST contain the qualifier
`Organization-controlled support activity. Not a tax receipt, bank statement,
payslip, proof of payment, or statement of funds available for withdrawal.`

Financial corrections MUST enter a later close and statement. Same-facts
presentation/accessibility repair MAY create an immutable artifact successor
without another user-visible financial version. Every history, HTML, or PDF
request MUST re-prove current authorization before enumeration and private-byte
access.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-80f38a4c247e67796db0"></a>

## D5 Support Reallocation Is Organization-authorized Purpose-compatible And Conserving

<!-- BEGIN CONTRACT {"id":"80f38a4c247e67796db0","name":"D5 Support Reallocation Is Organization-authorized Purpose-compatible And Conserving"} -->

One Support Reallocation Case MUST coordinate either `active reallocation` or
`exit disposition` without becoming balance, lifecycle, payment, accounting,
or source-purpose truth. Every disposition line MUST bind exact accepted-source
purpose authority, current policy, unreserved same-currency capacity, and an
immutable organization Decision. A worker request or preference MUST remain
nonbinding.

Internal reallocations MUST remain within one Tenant, Legal Entity, and ISO
currency. The source debit, destination credit or credits, exact coverage, and
identifier-only outbox MUST commit atomically under deterministic locking, and
both sides MUST enter one later Support Cycle Close together. External
charitable succession MUST require the exact authority, recipient, handoff,
payment/result proof, and one balanced source debit plus typed organization-
control/disposition counter-entry.

Exit handling MUST use an exact Worker Lifecycle Authority Reference and one
conserving Exit Disposition Manifest. Closure MUST be read-only and MUST occur
only after every residual, live obligation, reservation, future writer, and
next action has an explicit disposition or continuing owner. Phase 20 MUST keep
the D5 source family accounting-dark until separately certified.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-81edd0f4b5ed42d73e7d"></a>

## D2 Rail-qualified Admission Alone Advances Positive Support

<!-- BEGIN CONTRACT {"id":"81edd0f4b5ed42d73e7d","name":"D2 Rail-qualified Admission Alone Advances Positive Support"} -->

The system MUST credit a Field Account immediately upon an exact approved Phase 13 money-designation posting or finalized D21 Realized Support Basis, show reversals clearly as Gift reversals, and notify authorized missionaries in-app and by Resend email within tenant-permitted settings.

The system MUST append an immutable Gross Support Allocation crediting the live
Field Account balance immediately upon an exact approved Phase 13
money-designation posting (card/wallet payment succeeded, ACH payment
cleared/succeeded, or Finance-posted Phase 15 offline gift batch) or one exact
source-final D21 Realized Support Basis. An original noncash gift, FMV,
appraisal, estimate, or unposted/processing source (including ACH `processing`)
MUST NOT credit the monetary Field Account balance.

Optional source-family readiness evidence (provider settlement, offline deposit
outcome, or bank match) MAY inform Finance review, period tie-out, and Support
Cycle Close locking under a prospective Support Allocation Readiness Policy,
using `ready_for_close`, `waiting_for_evidence`, `needs_finance_review`, or
`blocked_by_integrity` in Finance's Support Close Readiness Projection, without
withholding approved gifts from the missionary's live balance.

Known refunds, ACH returns, chargebacks, NSF/bounced-check events, voids,
write-offs, and other adverse corrections MUST append immediately as clearly
labeled **Gift reversal** or correction occurrences reducing the live balance
transparently without erasing the original gift, and MUST NOT be suppressed by
tenant policy or provider outage. Redesignations and internal reallocations
MUST commit as complete atomic groups.

Authorized missionaries MUST be notified **in-app and by email (via Resend)** by
default for approved gifts and **Gift reversals** (alongside Phase 16 terminal
recurring misses, pauses, and cancellations) through the Phase 17/6 governed
notification spine using Core's **two-tier subtract-only model** (amended
2026-11-30): the organization sets the tenant ceiling per event category and
allowed channel (in-app and/or Resend email — all defaulting ON for both), and
within that enabled scope each authorized missionary independently chooses
per-event in-app on/off and email delivery (immediate, daily summary, or off —
defaulting to immediate + in-app). Multiple approved gifts posted together in
one offline check/gift batch MUST group into one email rather than sending one
email per gift.

Missionary source status detail MUST remain quiet by default while material
adverse outcomes (`Gift reversal` — `Partially refunded`, `Refunded`,
`Returned`, `Reversed`, or `Corrected`) remain clearly visible. When an
authorized user opens detail, the privacy-safe projection MUST use only the
source-supported plain-language states `Recorded`, `Processing`, `Received`,
`Not received`, `Partially refunded`, `Refunded`, `Returned`, `Corrected`,
`Reversed`, or `Under review`. `Declined` MAY appear only as optional attempt
detail when the source proves that exact outcome. `Received` means only that
the authoritative source currently records receipt by the organization; it MUST
NOT imply irrevocability, worker ownership, withdrawal authority, payroll, or
payment. Privacy filtering MUST occur before enumeration, counts, totals,
pagination, notification, export, cache, or realtime signal, and raw provider
reasons and identifiers MUST remain staff-only.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-8273919f42cc28ecc1f4"></a>

## D23 Expense Field Account Effects Use One Source-Family-Specific Prospective Recognition Profile

<!-- BEGIN CONTRACT {"id":"8273919f42cc28ecc1f4","name":"D23 Expense Field Account Effects Use One Source-Family-Specific Prospective Recognition Profile"} -->

`FieldAccountOperationsService` MUST resolve exactly one immutable, prospective
**Expense Field Account Effect Recognition Profile** for each exact Tenant,
Legal Entity, purpose, Field Account, ISO currency, and certified source family.
The profile MUST govern only support-balance inclusion timing; it MUST NOT be
presented as GAAP, tax, AP, payment, payroll, or QBO/Xero policy.

Every admitted slice MUST derive from an Approved Expense Snapshot and the
source-family-specific qualifying authority, freeze one PII-minimized **Expense
Field Account Effect Basis**, and consume exact non-reusable **Effect Coverage**.
Claimant-paid reimbursement, organization card, organization cash/direct pay,
and certified organization-payable families MUST use their distinct evidence
contracts. Approval alone, a card statement payment, claimant repayment,
generic `paid`/`posted`, or QBO/Xero state MUST NOT qualify an effect. D1/D11
close remains the only balance authority.

Claimant-reimbursable families MUST use D10/D16 Field Account Funding Coverage.
Organization-card, organization cash/debit/direct-payment, and certified-
payable families MUST instead use D10/D13 approved coverage plus their certified
source-owned actual coverage and MUST NOT require D16 settlement or
reimbursement coverage.

Ordinary positive or discretionary recognition MUST respect proved capacity.
Refunds, returns, reclassifications, failures, and mandatory adverse corrections
MUST use source- and cause-linked append-only deltas; the full correction MAY
expose a visible deficit under D11 and MUST NOT be silently capped or dropped.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-840312f4e8465497b804"></a>

## D9 Support Planning And Workspace Publication Are Optional And Purpose-separated

<!-- BEGIN CONTRACT {"id":"840312f4e8465497b804","name":"D9 Support Planning And Workspace Publication Are Optional And Purpose-separated"} -->

Every exact Tenant, Legal Entity, Support Assignment, purpose, and currency
scope MUST default to `Support planning not managed in Asym`. Not managed,
absent, hidden, unauthorized, stale, missing, and numeric zero MUST remain
different states.

An Approved Support Plan Version MUST be immutable, prospective,
nonoverlapping, same-currency, and organization-approved. It MAY define bounded
recurring and dated needs and one optional diagnostic reserve target. Phase 13
and Phase 21 activity, Phase 16 commitments, Finance-confirmed Field Account
Balances, D4 compensation, and Phase 28 goals MUST remain independent.

Balance Coverage and Reserve Position MUST use the exact compatible
Finance-confirmed Planning Coverage Base and MUST return absent or `Not
calculated` when a required input is missing. Commitment Forecast MUST remain a
separate optional comparison. One prospective Support Workspace Publication
Profile Version MUST select from the finite authorized modules and MUST NOT
widen access, change a formula, create source truth, or authorize external feed
delivery.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-98652d95644f621563b3"></a>

## D15 Reimbursement Handoffs Are Artifact-Always And Use One Qualified Execution Lane

<!-- BEGIN CONTRACT {"id":"98652d95644f621563b3","name":"D15 Reimbursement Handoffs Are Artifact-Always And Use One Qualified Execution Lane"} -->

`FieldAccountOperationsService` MUST create one immutable, content-addressed,
schema-versioned, PII-minimized **Reimbursement Handoff Package** from exact
Reimbursement Obligations. Creating, previewing, retrieving, downloading, or
redownloading a package MUST NOT release it. One explicit release MUST create
one immutable **Reimbursement Execution Claim** and non-overlapping
**Reimbursement Handoff Coverage** assigning every released unit to exactly one
qualified `Handle outside Asym`, payroll-draft, or AP-draft lane.

D15 MUST consume only a current immutable D16 Reimbursement Obligation. Package,
handoff, provider, or payment commands MUST NOT establish, cancel, reduce,
supplement, or correct that obligation; those changes require the core D16
settlement owner's append-only command.

Handoff Coverage, Field Account Funding Coverage, and Reimbursement Payment
Coverage MUST remain independent. Provider-draft acceptance, a handoff
attestation, a payslip, payroll completion, an Accounting Release, QBO/Xero
readback, or bank reconciliation MUST NOT prove claimant payment. Only an exact,
source-labelled **External Payment Occurrence** with its stated evidence strength
MAY create payment coverage. An ambiguous provider operation MUST be inspected
before retry; recovery MUST be append-only and limited to residual units proved
unexecuted. Phase 20 MUST remain the only QBO/Xero Accounting writer.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-9d20de11bddfb5bff29b"></a>

## D18 Travel Allowance Calculations Are Certified Policy-Pinned And Explainable

<!-- BEGIN CONTRACT {"id":"9d20de11bddfb5bff29b","name":"D18 Travel Allowance Calculations Are Certified Policy-Pinned And Explainable"} -->

`FieldAccountOperationsService` MUST treat Travel Allowance Calculation as one
optional module inside the single winning D13 Expense Governance Profile. The
default MUST be **Actual expenses only**. Enabled methods MUST come from the
bounded typed catalog: mileage, fixed allowance, actual-against-limit, supported
combinations, or evidence-backed calculation outside Asym.

Every calculation MUST pin the exact incurred-date profile, source package or
tenant-owned schedule, applicability decision, source-owned relationship,
jurisdiction, location, policy/tax period, currency, trip/vehicle facts,
coverage, unit, rounding, and relevant cumulative capacity. Source authority,
tenant/adviser applicability, calculation, approval, Field Account effect,
payment, accounting, tax, and legal classification MUST remain separate.
Claimants MUST receive the exact result and an accessible **How this was
calculated** explanation, while a complete external-calculation path remains
available for unsupported or uncertain cases.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-9eb6242ac60f9e602950"></a>

## D1 Finance-closed Support Cycles Preserve Independent Financial Truth

<!-- BEGIN CONTRACT {"id":"9eb6242ac60f9e602950","name":"D1 Finance-closed Support Cycles Preserve Independent Financial Truth"} -->

The product MUST expose one tenant-, actor-, environment-, and Legal-Entity-scoped `FieldAccountOperationsService` as the public business boundary for Phase 21 commands and queries.

The product MUST expose one tenant-, actor-, environment-, and Legal-Entity-
scoped `FieldAccountOperationsService` as the public business boundary for
Phase 21 commands and queries. Routes, server actions, jobs, callbacks, UI
mutations, imports, and provider adapters MUST delegate to this service and
MUST NOT independently infer scope, authorization, financial meaning, or retry
safety.

Under the 2026-11-30 founder amendment, each Field Account MUST maintain one
live organization-controlled support balance per ISO currency rather than a
provisional-vs-Finance-confirmed balance split. Approved monetary gifts
(card/wallet succeeded, ACH cleared/succeededâ€”never while `processing`â€”
Finance-posted Phase 15 offline gift batches, or finalized D21 noncash proceeds
manifests) MUST credit the live Field Account balance immediately as immutable
Gross Support Allocation occurrences. Refunds, chargebacks, ACH returns,
bounced checks/NSF, voids, and write-offs MUST append immediately as clearly
labeled **Gift reversal** occurrences that reduce the live balance
transparently without erasing the original gift. Administrative assessments
(when enabled), approved expenses, reallocations, and compensation/payout
transfers MUST remain separate, clearly labeled append-only entries on the same
account.

Each Tenant MUST use one supported Support Cycle cadence, with monthly as the
guided default and biweekly as the bounded alternative. A Support Cycle MUST
progress through `Collecting`, `Finance review`, and `Closed`. An immutable
Support Cycle Close backed by a fresh Support Cycle Integrity Manifest MUST
lock immutable period statements, assessment-period determinations, and finance
bookkeeping/tie-out evidence rather than withholding approved gifts from the
missionary's live balance.

Phase 13 contribution truth, Phase 21 Field Account truth, Expense Claim and
Reimbursement Obligation truth, reimbursement-handoff truth, Phase 20
accounting truth, tenant payroll/AP execution, External Payment Occurrences,
and QBO/Xero books and final reconciliation MUST remain independently
authoritative. The system MUST NOT collapse them into one mutable `available`,
`paid`, `exported`, `synced`, `reconciled`, or `complete` flag.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-a215e2fcc02c59664e29"></a>

## D13 Expense Governance Uses One Incurred-date Policy And Human Review Route

<!-- BEGIN CONTRACT {"id":"a215e2fcc02c59664e29","name":"D13 Expense Governance Uses One Incurred-date Policy And Human Review Route"} -->

The Expense Program MUST be prospectively off by default. When enabled, it MUST
resolve exactly one immutable Expense Governance Profile Version per Expense
Claim Version item/split using the source-backed incurred-date context and the
closed code-owned specificity lattice. Same-profile maximal matches MAY
collapse; conflicting incomparable maxima MUST create a governance conflict
only for the exact affected coverage. Tenants MUST NOT define rule order,
numeric priority, scripts, formulas, or workflow graphs.

Policy selection MUST use the incurred date; an Expense Approval Route Version
MUST resolve separately at submission into an immutable Approval Assignment
Snapshot. Reviewers MUST be humans with current operation-scoped authority and
no prohibited conflict. Self-, AI-, timeout-, email-link-, and automatic
approval MUST be denied. Review Actions and reassignment/delegation MUST append
and MUST NOT rewrite prior authority or action provenance.

Exact thresholds MUST use integer minor units in one ISO currency. The system
MUST NOT perform implicit FX. D10's four line dispositions remain exhaustive;
policy findings and Reviewer Exceptions MUST NOT become extra dispositions.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-ae8417c1dbe9e75b09b9"></a>

## D23 Expense Field Account Effects Use One Source-Family-Specific Prospective Recognition Profile

<!-- BEGIN CONTRACT {"id":"ae8417c1dbe9e75b09b9","name":"D23 Expense Field Account Effects Use One Source-Family-Specific Prospective Recognition Profile"} -->

`FieldAccountOperationsService` MUST resolve exactly one immutable, prospective
**Expense Field Account Effect Recognition Profile** for each exact Tenant,
Legal Entity, purpose, Field Account, ISO currency, and certified source family.
The profile MUST govern only support-balance inclusion timing; it MUST NOT be
presented as GAAP, tax, AP, payment, payroll, or QBO/Xero policy.

Every admitted slice MUST derive from an Approved Expense Snapshot and the
source-family-specific qualifying authority, freeze one PII-minimized **Expense
Field Account Effect Basis**, and consume exact non-reusable **Effect Coverage**.
Claimant-paid reimbursement, organization card, organization cash/direct pay,
and certified organization-payable families MUST use their distinct evidence
contracts. Approval alone, a card statement payment, claimant repayment,
generic `paid`/`posted`, or QBO/Xero state MUST NOT qualify an effect. Under the
2026-11-30 live-balance D1 amendment, each qualified expense slice updates the
single live per-currency Field Account balance when its source-family-specific
recognition profile and coverage authority below are satisfied (without altering
immediate D2 gift-credit admission), while D1/D11 Support Cycle Close locks
immutable period statements, assessments, and tie-out integrity rather than
acting as the sole balance gate.

Claimant-reimbursable families MUST use D10/D16 Field Account Funding Coverage.
Organization-card, organization cash/debit/direct-payment, and certified-
payable families MUST instead use D10/D13 approved coverage plus their certified
source-owned actual coverage and MUST NOT require D16 settlement or
reimbursement coverage.

Ordinary positive or discretionary recognition MUST respect proved capacity.
Refunds, returns, reclassifications, failures, and mandatory adverse corrections
MUST use source- and cause-linked append-only deltas; the full correction MAY
expose a visible deficit under D11 and MUST NOT be silently capped or dropped.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-c318a4ce4b8f374486ce"></a>

## D1 Finance-closed Support Cycles Preserve Independent Financial Truth

<!-- BEGIN CONTRACT {"id":"c318a4ce4b8f374486ce","name":"D1 Finance-closed Support Cycles Preserve Independent Financial Truth"} -->

The product MUST expose one tenant-, actor-, environment-, and Legal-Entity-
scoped `FieldAccountOperationsService` as the public business boundary for
Phase 21 commands and queries. Routes, server actions, jobs, callbacks, UI
mutations, imports, and provider adapters MUST delegate to this service and
MUST NOT independently infer scope, authorization, financial meaning, or retry
safety.

Each Tenant MUST use one supported Support Cycle cadence, with monthly as the
guided default and biweekly as the bounded alternative. A Support Cycle MUST
progress through `Collecting`, `Finance review`, and `Closed`. The system MUST
advance the through-dated **Finance-confirmed Field Account Balance** only by an
immutable Support Cycle Close backed by a fresh Support Cycle Integrity
Manifest, or by a later source-covered append-only correction. Open-cycle
activity MUST remain separately provisional.

Phase 13 contribution truth, Phase 21 Field Account truth, Expense Claim and
Reimbursement Obligation truth, reimbursement-handoff truth, Phase 20
accounting truth, tenant payroll/AP execution, External Payment Occurrences,
and QBO/Xero books and final reconciliation MUST remain independently
authoritative. The system MUST NOT collapse them into one mutable `available`,
`paid`, `exported`, `synced`, `reconciled`, or `complete` flag.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-c4cd2cf9eea0a718eea5"></a>

## D11 Field Account Integrity Is Layered Scope-bounded And Cause-repaired

<!-- BEGIN CONTRACT {"id":"c4cd2cf9eea0a718eea5","name":"D11 Field Account Integrity Is Layered Scope-bounded And Cause-repaired"} -->

Every Field Account Occurrence MUST be an immutable source-addressed semantic
unit whose same-currency Field-Account-side and independently persisted
organization-control-side entries form one atomic balanced effect. The derived
Field Account Control Position MUST be compared with the complete account side
per Tenant, Legal Entity, and ISO currency.

Integrity MUST be enforced at four layers: database structure, command/source
admission, a fresh Support Cycle close proof, and workload-shaped scheduled or
on-demand verification. Each Support Cycle Integrity Manifest MUST cover the
exact half-open business interval and captured monotonic ingestion interval,
opening/activity/closing/control positions, unique source coverage, complete
groups, and the exact included/reserved/disclosed relationship for every
covered open position. A partial, stale, sampled, cached, or timestamp-only
check MUST NOT authorize close.

Discretionary uses, opening positions, reallocation, compensation, expense
effects, and support-cost applications MUST NOT overdraw the exact eligible
capacity. Mandatory source-owned adverse corrections MUST nevertheless append
even when they expose a visible deficit; they MUST NOT be suppressed, clamped,
plugged, or converted into an invented suspense entry. Integrity Cases MUST be
cause-owned and clear only after the owning repair plus fresh complete proof.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-c689389cbfdf39441e18"></a>

## D21 Noncash Support Realization Bridges Exact Source-Final Proceeds Without Creating A Second Gift

<!-- BEGIN CONTRACT {"id":"c689389cbfdf39441e18","name":"D21 Noncash Support Realization Bridges Exact Source-Final Proceeds Without Creating A Second Gift"} -->

`FieldAccountOperationsService` MUST preserve Phase 13 authority over the
original noncash Contribution, donor, accepted purpose, gift date, valuation,
receipt, supporter, and fundraising truth, and Phase 15 authority over asset
lots, disposition, proceeds, finality, and correction. Neither an appraisal nor
the original noncash posting MAY create monetary Field Account support.

Only an exact source-final **Noncash Support Realization Manifest** with
non-overlapping quantity and proceeds coverage MAY produce one **Realized
Support Basis** for D2 admission. The default treatment MUST use exact
net-realized proceeds; a prospective proof-gated organization-absorbed exact
cost treatment MAY be used where supported. Partial, pooled, installment, and
terminal dispositions MUST conserve exact source coverage. D3 MAY assess only
the realized basis, D5 owns purpose succession, D11 owns the closed effect, and
Phase 20 alone owns later accounting delivery.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-c788b22e593138681dbf"></a>

## D20 Organization Support Cost Applications Are Source-Authoritative And Absent Unless Enabled

<!-- BEGIN CONTRACT {"id":"c788b22e593138681dbf","name":"D20 Organization Support Cost Applications Are Source-Authoritative And Absent Unless Enabled"} -->

`FieldAccountOperationsService` MUST expose the D20 lane only for prospectively
enabled, capability-certified source families whose canonical semantic owner is
D20. Canonical meaning, not configuration availability, MUST choose the owner;
facts owned by D3, D4, D10/D13, D21, Phase 20 D19, AP, payroll, or accounting
MUST NOT fall into D20 when their owning lane is disabled or degraded.

The guided default MUST be **Organization covers it**. An enabled application
MUST pin one economic-occurrence root, source-final evidence, purpose-compatible
bearing policy, exact externally supplied currency result, one immutable
per-currency conserving manifest, and non-reusable Funding Coverage before a
D1/D11 close may recognize it. Unresolved targets MUST NOT enter close.
Ordinary positive or discretionary applications MUST NOT create a deficit;
bounded carryforward MAY preserve residual tranches. Mandatory source-owned
adverse corrections, however, MUST append in full under D11 and MAY expose a
visible deficit with smallest-scope containment.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-d568e8bce6f1e1a361c0"></a>

## D1 Finance-closed Support Cycles Preserve Independent Financial Truth

<!-- BEGIN CONTRACT {"id":"d568e8bce6f1e1a361c0","name":"D1 Finance-closed Support Cycles Preserve Independent Financial Truth"} -->

The product MUST expose one tenant-, actor-, environment-, and Legal-Entity-scoped `FieldAccountOperationsService` as the public business boundary for Phase 21 commands and queries.

The product MUST expose one tenant-, actor-, environment-, and Legal-Entity-
scoped `FieldAccountOperationsService` as the public business boundary for
Phase 21 commands and queries. Routes, server actions, jobs, callbacks, UI
mutations, imports, and provider adapters MUST delegate to this service and
MUST NOT independently infer scope, authorization, financial meaning, or retry
safety.

Under the 2026-11-30 founder amendment, each Field Account MUST maintain one
live organization-controlled support balance per ISO currency rather than a
provisional-vs-Finance-confirmed balance split. Approved monetary gifts
(card/wallet succeeded, ACH cleared/succeeded—never while `processing`—
Finance-posted Phase 15 offline gift batches, or finalized D21 noncash proceeds
manifests) MUST credit the live Field Account balance immediately as immutable
Gross Support Allocation occurrences. Refunds, chargebacks, ACH returns,
bounced checks/NSF, voids, and write-offs MUST append immediately as clearly
labeled **Gift reversal** occurrences that reduce the live balance
transparently without erasing the original gift. Administrative assessments
(when enabled), approved expenses, reallocations, and compensation/payout
transfers MUST remain separate, clearly labeled append-only entries on the same
account.

Each Tenant MUST use one supported Support Cycle cadence, with monthly as the
guided default and biweekly as the bounded alternative. A Support Cycle MUST
progress through `Collecting`, `Finance review`, and `Closed`. An immutable
Support Cycle Close backed by a fresh Support Cycle Integrity Manifest MUST
lock immutable period statements, assessment-period determinations, and finance
bookkeeping/tie-out evidence rather than withholding approved gifts from the
missionary's live balance.

Phase 13 contribution truth, Phase 21 Field Account truth, Expense Claim and
Reimbursement Obligation truth, reimbursement-handoff truth, Phase 20
accounting truth, tenant payroll/AP execution, External Payment Occurrences,
and the Legal Entity's books of record and their final reconciliation MUST
remain independently authoritative. The system MUST NOT collapse them into one mutable `available`,
`paid`, `exported`, `synced`, `reconciled`, or `complete` flag.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-cd700279e3ed90013ec8"></a>

## D22 Prospective Expense Authorization Is Optional Exact And Separate From Actual Expense Truth

<!-- BEGIN CONTRACT {"id":"cd700279e3ed90013ec8","name":"D22 Prospective Expense Authorization Is Optional Exact And Separate From Actual Expense Truth"} -->

For each Tenant and Legal Entity, **Prospective Expense Authorization** MUST be
independently `not_managed_in_asym` by default. When off, it MUST be structurally
absent from navigation, actions, queues, counts, notifications, reporting, API
enumeration, and DOM. A tenant MAY prospectively enable
`available_when_helpful` or `required_for_selected_expenses` through D13's
bounded non-stacking scope resolution.

`FieldAccountOperationsService` MUST preserve separate immutable Request
Versions, private plan-evidence coverage, submission-time Governance
Resolution, operation-scoped Approval Assignment Snapshot, human Review Action,
and exact Organization Authorization Decision. A decision MUST pin claimant,
purpose, certified family, positive ceiling, one ISO currency, half-open
incurrence window, conditions, route, and governing versions. Later claims MUST
consume exact non-overlapping Authorization Coverage; unused capacity MUST be
released only when proved unused, never by timer. Offline drafts MAY be
resumable, but submission, withdrawal, decision, reservation, release, and
application MUST require committed online results.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-dd4248352dcd8a04a5a9"></a>

## D25 Expense Claim Resolution Is Exceptional Cause-Owned And Exact-Scope

<!-- BEGIN CONTRACT {"id":"dd4248352dcd8a04a5a9","name":"D25 Expense Claim Resolution Is Exceptional Cause-Owned And Exact-Scope"} -->

`FieldAccountOperationsService` MUST open an immutable **Expense Claim
Resolution Case** only for an actual issue in the closed cause catalog:
information required, claimant withdrawal requested, claimant review requested,
organization source error, policy application question, claimant unavailable or
identity changed, or downstream-effect conflict. The case MUST pin the exact
Tenant, Legal Entity, Expense Program, claimant, stable claim and triggering
version, item/split/purpose/currency coverage, cause contract, source owner,
governing versions, and complete proportional **Downstream Impact Manifest**.

Same-cause duplicates MUST converge while distinct causes remain separate and
may be grouped only for presentation. Clean separable claim coverage MUST
continue. The root source owner MUST create every correction or successor;
D25 MUST only coordinate actor-attributed actions and dispositions. A case MUST
complete only after root-owner proof and an explicit disposition for every
affected downstream family. Completion MUST NOT imply approval, obligation,
funding, payment, Field Account inclusion, statement correction, accounting,
provider acceptance, posting, or reconciliation.

D25 MUST route any qualified Reimbursement Obligation cancellation, reduction,
supplement, or correction request to the core D16 settlement owner. It MUST
route resulting handoff, provider-inspection, payment, return, or residual
recovery work separately to D15 and MUST NOT let either result substitute for
the other.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-e109239d309d243dc25f"></a>

## D3 Administrative Assessments Use One Prospective Non-stacking Profile

<!-- BEGIN CONTRACT {"id":"e109239d309d243dc25f","name":"D3 Administrative Assessments Use One Prospective Non-stacking Profile"} -->

Every Tenant and Legal Entity MUST begin with an explicit immutable
`No administrative assessment` profile. Missing or corrupt baseline
configuration MUST be an integrity failure and MUST NOT silently resolve to
zero or another profile.

The product MUST support only the bounded ratified assessment methods and MUST
resolve exactly one winning Administrative Assessment Profile for an exact
Field Account and source occurrence. Specificity MUST be: exact Field Account;
explicit worker-classification plus lifecycle-stage combination; one
nonconflicting single axis; then Legal Entity/currency default. Equal-rank
single-axis assignments selecting different profiles MUST emit the typed cause
`assessment_profile_resolution_conflict`. D2's Support Close Readiness
Projection alone MUST map that cause to `blocked_by_integrity`; D11 alone MUST
own any durable exception case. Profiles and source-family treatments MUST
replace, not stack with, one another.

Assessment Periods MUST be monthly and per currency independently of Support
Cycle cadence. Percentage components MUST be rounded once in currency minor
units. A minimum/cap profile MUST calculate
`monthly_target = min(max(raw_percentage_total, minimum_or_zero), cap_or_infinity)`
and publish the difference as one period adjustment. Fixed, service, minimum,
cap, and source-linked components MUST remain separately typed. Corrections
MUST use original source/period coverage and append rather than mutate.

The first successfully committed Support Cycle Close in strict contiguous close
order whose exact through boundary reaches or passes an Assessment Period end
MUST own that period's initial Determination. The Determination MUST total only
source-linked percentage effects whose underlying Gross Support Allocations are
D2-admitted through unique Support Cycle Admission Coverage and whose
source-effective instant falls within the exact half-open
`[period_start, period_end)` interval. Its captured ingestion boundary MUST
prove which facts were available. The Determination MUST exclude every
provisional or unqualified fact and MUST NOT widen the Assessment Period,
including when a delayed or consolidated close has captured next-period facts.
A close MUST use compare-and-swap against the immediately preceding committed
boundary; no later-boundary candidate may commit while an earlier boundary is
open. Exactly one initial Determination MAY exist for the complete Tenant,
Legal Entity, Field Account/assignment scope, currency, and Assessment Period
key. The Determination MUST record the one resolved Profile Version, but Profile
Version MUST NOT partition uniqueness. Semantic idempotency, the same-scope
unique constraint, and compare-and-swap MUST make owner-close retry an exact
replay and MUST prevent any concurrent or later close from creating a second
determination. A delayed or consolidated close qualifies only when its manifest
proves it is the next contiguous boundary and completely covers the intervening
interval. Later-qualified in-period source facts MUST remeasure through
append-only successors without widening or rewriting the original
Determination.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-e588b4dbe57850c261d5"></a>

## D2 Rail-qualified Admission Alone Advances Positive Support

<!-- BEGIN CONTRACT {"id":"e588b4dbe57850c261d5","name":"D2 Rail-qualified Admission Alone Advances Positive Support"} -->

The system MUST derive a provisional Support Allocation Candidate only from an
exact eligible Phase 13 posted money-designation occurrence or one exact
source-final D21 Realized Support Basis. An original noncash gift, FMV,
appraisal, estimate, or unposted/processing source MUST NOT create a monetary
candidate.

One immutable prospective Support Allocation Readiness Policy MUST define the
source-labelled evidence required for a positive candidate in each exact
Tenant, Legal Entity, currency, and bounded source-family scope. The disposable
Support Close Readiness Projection MUST use only
`ready_for_close`, `waiting_for_evidence`, `needs_finance_review`, or
`blocked_by_integrity`. Only immutable Support Cycle Admission Coverage created
by a valid close MAY advance ordinary positive activity into the
Finance-confirmed Field Account Balance.

Known refunds, ACH returns, chargebacks, NSF events, voids, write-offs, and
other adverse corrections MUST enter the applicable open close or append-only
correction path and MUST NOT be suppressed by tenant policy or provider
outage. Redesignations and internal transfers MUST be admitted as complete
atomic groups.

Missionary source status MUST be hidden by default. When an authorized user
opens detail, the privacy-safe projection MUST use only the source-supported
plain-language states `Recorded`, `Processing`, `Received`, `Not received`,
`Partially refunded`, `Refunded`, `Returned`, `Corrected`, `Reversed`, or
`Under review`. `Declined` MAY appear only as optional attempt detail when the
source proves that exact outcome. `Received` means only that the authoritative
source currently records receipt by the organization; it MUST NOT imply
irrevocability, provider-balance availability, close admission, spendability,
payroll, or payment. Privacy filtering MUST occur before enumeration, counts,
totals, pagination, notification, export, cache, or realtime signal, and raw
provider reasons and identifiers MUST remain staff-only.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-eb01d45518c6a587761a"></a>

## D27 Production Activation Composes Existing Authorities Through D17's Sole Cutover

<!-- BEGIN CONTRACT {"id":"eb01d45518c6a587761a","name":"D27 Production Activation Composes Existing Authorities Through D17's Sole Cutover"} -->

`FieldAccountOperationsService` MUST compose one immutable Phase 21 **Release
Generation**, one prospective **Field Accounts Adoption Plan Version**, and one
content-addressed **Go-Live Readiness Manifest** bound to the exact Tenant,
Legal Entity, ISO currency, complete Support Assignment and source-family
census, environment, code/schema generation, and D17 half-open boundary. D27
MUST reference, not recreate, weaken, waive, or reinterpret D1-D26 or owning
phase facts. D17 MUST remain the sole Operational Cutover and D11 the sole close
and integrity authority.

Synthetic demonstration, provider sandbox evidence, and a production-authorized
complete-cohort read-only shadow MUST be separate proof classes. Shadow work
MUST be structurally side-effect-dark. Final activation MUST reprove actor,
permission, source, cohort, policy, mapping, manifest, revocation, and generation
inside D17's CAS fence. Unselected optional capabilities MUST be absent or Not
used, not blockers. Later optional capabilities MUST use prospective Adoption
Plan successors without reopening core activation.

The **Field Accounts Operational Readiness Projection** MUST be disposable,
rebuildable, explicitly through-dated, and recomputed from current owning proof,
revocations, and freshness facts. It MUST NOT be stored or consumed as
activation, authority, close, publication, delivery, posting, reconciliation,
payroll, payment, or permission truth, and MUST NEVER be accepted as command
input or a precondition token. A green, stale, absent, or rebuilding projection
MUST NOT change financial state; only D17's final CAS-guarded reproof and
Operational Cutover can activate Core Field Accounts.

After activation, cause-owned containment MUST stop only affected new positive
or discretionary behavior while preserving immutable history, authorized
reads, D26 export, established obligations, artifact/manual continuity, and all
mandatory adverse corrections. D27 MUST NOT provide a global tenant enable bit,
force pass, force close, random financial canary, shadow side effect, destructive
rollback, or implied downstream success.

Production certification MUST prove the complete Mission Control and missionary
journeys at WCAG 2.2 AA: keyboard-only operation, visible unobscured focus,
logical focus restoration, linked error summary and inline errors, semantic
status announcements, forced-colors and reduced-motion behavior, screen-reader
names and relationships, and meaningful HTML independent of a PDF. Essential
content and actions MUST reflow at 320 CSS pixels and at 400 percent text zoom
without a critical two-dimensional table dependency. Exact ISO currencies,
currency exponent rules, business timezones, long localized labels, locale
number/date formats, pluralization, and RTL layout MUST preserve financial
meaning. Device-local drafts and resumable uploads MAY preserve work during
interruption, but close, submission, approval, release, cutover, policy
activation, and payment-evidence actions MUST require an online committed
server result and MUST NOT use optimistic financial success.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->

<!-- prettier-ignore-start -->

<a id="contract-fedbb7e1a9ac309c7ba5"></a>

## D14 Organization Card Evidence Is File-first Source-final And Non-authoritative For Approval

<!-- BEGIN CONTRACT {"id":"fedbb7e1a9ac309c7ba5","name":"D14 Organization Card Evidence Is File-first Source-final And Non-authoritative For Approval"} -->

The organization-card lane MUST be optional and structurally absent when not
enabled. Its only launch-authoritative import format MUST be a recognized
machine-readable CSV under one immutable Organization Card Import Profile
Version. PDF MAY be retained as supporting evidence, but PDF/OCR, XLSX,
free-form files, and AI output MUST NOT create transaction truth. Personal-card
batch browsing MUST remain out of scope.

Each import MUST be privately staged, identify the exact Tenant, Legal Entity,
Card Source, billing currency, source profile, file digest, and row provenance,
and produce an overlap-aware preview. Atomic acceptance MUST persist one
Activity Import Manifest and only structurally safe source-final rows. Exact
issuer transaction identity is preferred; a repeated scoped file digest is a
no-op; similarity MAY create `Possible overlap` but MUST NOT merge evidence.

Organization Card Transaction Evidence and Source Adjustment Evidence MUST be
immutable and append-only. Exact same-billing-currency Evidence Coverage MUST
conserve every source amount into business claim coverage,
personal/nonbusiness coverage, and unresolved residual. The import MUST NOT
create expense approval, Reimbursement Obligation, Field Account effect,
payment, issuer settlement, card-liability payment, Accounting Release, or
QBO/Xero reconciliation truth.

<!-- END CONTRACT -->

<!-- prettier-ignore-end -->
