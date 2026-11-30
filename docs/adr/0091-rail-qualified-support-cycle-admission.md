# ADR-0091: Immediate approved-gift crediting, reversal transparency, and quiet missionary gift status

**Status:** Accepted (founder ruling, Phase 21 grill session — D2; amended 2026-11-30 by founder ruling)

Phase 21 creates immutable monetary Gross Support Allocations only from exact
approved Phase 13 money-designation postings (card/wallet payment succeeded,
ACH payment cleared/succeeded—never while `processing`—or Finance-posted
Phase 15 offline gift batch) or one exact source-final D21 Noncash Support
Realization Manifest. An original noncash posting, FMV, recognized value,
appraisal, estimate, or uncovered disposition remains activity only and is
structurally ineligible for a monetary Gross Support Allocation.

Under the **2026-11-30 founder amendment**, approved gifts credit the Field
Account's single **live support account balance** immediately upon source
approval/posting rather than waiting in a provisional bucket for a Support Cycle
Close, Stripe settlement, or bank deposit. Known refunds, ACH returns,
chargebacks, bounced checks/NSF, voids, write-offs, redesignations, and
corrections post immediately as clearly labeled **Gift reversal** or balanced
correction occurrences that reduce or adjust the live balance transparently
without erasing the original gift; both sides of a redesignation or internal
reallocation enter atomically together. Optional Finance readiness evidence
(provider settlement, offline deposit, bank match) remains available for
Finance review, bookkeeping tie-out, and Support Cycle Close statement locks,
without withholding approved gifts from the missionary's live balance. _(Dated
history, superseded 2026-11-30: the original 2026-07-28 D2 ruling held approved
gifts as provisional candidates gated behind Support Allocation Readiness Policy
and Support Cycle Admission Coverage before advancing a separate
Finance-confirmed balance.)_ Phase 21 D17's one-time Field Account Operational
Cutover establishes the initial opening position; thereafter immutable approved
allocations, reversals, assessments, expenses, reallocations, and compensation
effects derive the live balance continuously while Support Cycle Closes lock
immutable period statements and bookkeeping evidence.

Immediate balance crediting is not worker ownership, cash-out, compensation
approval, or permission to withdraw; the organization retains legal ownership
and discretion over funds. Exact provider terms such as Stripe Balance
Transaction `available` remain finance-only evidence and do not become
missionary-facing language.

Missionaries receive one privacy-filtered **Missionary Support Activity
Projection** alongside the single live support balance (when published) and
default **in-app and Resend email notifications** for approved gifts and gift
reversals (immediate by default, with a simple missionary preference for daily
email summary or in-app only, and offline check batches grouped into one email).
D19 scopes each projection and notification to one exact Tenant, Legal Entity,
Support Assignment, purpose, and currently authorized Principal/Active Tenant
Assignment; a Party's several Support Assignments are never combined. It
composes Phase 13 effective contribution facts, Phase 14's
`getSupporterRoster`, Phase 16's safe recurring-support statements, and the
Phase 3/10/12 projection and authorization floor. Ordinary recorded gifts need
no status badge. Material corrections and **Gift reversals** remain prominently
visible in plain language (`Gift reversal` — `Refunded`, `Partially refunded`,
`Returned`, `Reversed`, or `Corrected`). An accessible optional disclosure uses
plain source language such as `Recorded`, `Processing`, `Received`,
`Not received`, `Returned`, `Refunded`, `Reversed`, or `Corrected`; an exact
`Declined` outcome may appear only when the source proves it, never with a
private provider reason. The projection and notifications never expose raw
provider, deposit, payout, Bank Match, close-readiness, or accounting state.
When D21 applies, one quiet grouped lifecycle may relate the original noncash
gift to its later realized support. It never creates or displays a second gift,
and it never presents valuation, disposition costs, or proceeds as
worker-available or paid.

Phase 21 does not own supporter contact fields, donor CRUD, notes, tasks,
appeals, newsletters, or coaching. Phase 14 remains the roster authority and
Phase 28 owns the support-raising CRM. Restricted and anonymous facts are
filtered before counts, totals, search, pagination, notifications, exports,
and caching.

This design rejects a universal settlement flag, a QBO/Xero prerequisite, a
rules DSL, mutable retroactive policy, half-admitted balanced movements,
deferrable adverse corrections, a Phase 21 donor/contact CRM, and any
missionary-facing claim that provider settlement makes funds available to the
worker. It also rejects valuation-as-support and any attempt to admit a noncash
source without the exact D21 realization manifest.

See [ADR-0110 — Source-mode-honest Noncash Support Realization](./0110-source-mode-honest-noncash-support-realization.md).
