# SiteStacker Parity Phase Map

## Documentation reconciliation — 2026-09-16

AL-1861 adopts the ratified Phase 22–26 planning packages together on this
reconciliation branch, preserving their owner amendments and qualification
boundaries. The original source PRs [#1323](https://github.com/Asymmetric-al/core/pull/1323),
[#1340](https://github.com/Asymmetric-al/core/pull/1340),
[#1558](https://github.com/Asymmetric-al/core/pull/1558),
[#1564](https://github.com/Asymmetric-al/core/pull/1564) and
[#1657](https://github.com/Asymmetric-al/core/pull/1657) remain unmerged as of this
snapshot. Their open state does not erase the decisions adopted here, and this
documentation change does not implement, activate or dispatch product work.

Use the [document-authority guide](../../ai/document-authority.md) and
[reconciliation source manifest](../../ai/audits/2026-09-16-documentation-reconciliation-sources.json)
to distinguish integrated planning from exact source captures. Prior source-PR
states, ticket frontiers, check results and publication restrictions are dated
evidence; current implementation requires the accepted owning contracts and
qualified producer seams. Read the current phase entries cumulatively; a later
phase never silently replaces another domain's authority.

_A short orientation guide for future PRDs, issues, tickets, and implementation PRs._

> **Read this first.** Before you write a PRD, GitHub issues, implementation
> tickets, or a new implementation PR for SiteStacker parity, read this map so
> you understand the order, the dependencies, what comes later, and what must
> not be built too early. The goal is to keep each phase's work from becoming
> isolated.

## What this is (and is not)

This is a **project map for the whole long-running SiteStacker parity effort** —
where you are, what came before, what comes next, and which later phases depend
on today's decisions.

This is an orientation mirror, not an independent PRD. Resolve authority by
the owning domain and explicit accepted amendments, using the
[document-authority guide](../../ai/document-authority.md). Current owner PRDs,
OpenSpec and accepted ADRs remain binding for their exact scope; later roadmap
shorthand never transfers their authority.

[Roadmap v3](roadmap.md), adopted 2026-09-22 and extended with Phases 45–48 on
2026-11-30 (ADR-0245) and Phase 49 on 2026-12-22 (ADR-0246), governs the phases, stable slugs, scope and dependencies. Its table wins if this mirror disagrees.
The [complete program adoption packet](../program-roadmap/README.md) routes the
Workflow, hybrid Web, SMS and enterprise identity specifications, acceptance
maps, retained owner constraints and exact source provenance. The charter and
parity matrix distinguish planned, built, live and confirmed behavior.

## First principles before you build

Do not blindly preserve the current implementation just because it exists. Use
the repo as **evidence, not unquestioned authority**. Before building, writing
issues, or shaping a PRD, ask:

- What is the real user need?
- Which product surface should own this experience?
- What is the cleanest source of truth?
- Who can see it, edit it, export it, send it, or publish it?
- What future phase could this decision affect?
- Does this fit the OpenSpec surface boundaries?
- Does this create duplicate logic or a future refactor?
- Are we copying SiteStacker too literally instead of building a better
  Asym-native pattern?

When you meet an existing implementation, **classify it before relying on it**:

1. **Durable pattern** — intentional, documented, aligned with OpenSpec. Prefer
   to preserve.
2. **Useful precedent** — helpful, probably worth following, may need
   refinement.
3. **Temporary bridge** — helped an earlier phase move, not automatically the
   long-term product pattern.
4. **Implementation accident** — exists because of earlier constraints, speed,
   or partial work.
5. **Conflict with first principles** — works today but conflicts with the
   better product, security, source-of-truth, or UX model.

Do not build future architecture on a **temporary bridge** or an
**implementation accident** without making a fresh decision.

## Modern SiteStacker parity, not a clone

We pursue **modern SiteStacker parity**, not a SiteStacker clone. Match the
useful ministry outcomes SiteStacker delivers, using better modern product
patterns where they help:

- clear source-of-truth ownership and role-scoped surfaces
- server-side trust boundaries and strong audit trails
- safer donor privacy and cleaner public/authenticated separation
- rules-first receipt and statement behavior (not template-first)
- clear, source-specific provider boundaries: Asym owns its operational
  intent, source coverage, and audit evidence; Stripe, banks, and QBO/Xero
  remain authoritative for the exact external facts and outcomes each
  produces
- better CRM data-health, recovery, and reconciliation paths
- better testing, evidence, accessibility, and responsive UX

This mirrors the charter's definition of parity: _"can a missions org get the
same real-world job done here?"_ — not _"did we replicate SiteStacker's
screens?"_

## A note on phase numbers — read before trusting a file name

**Roadmap v2 (2026-07-07) renumbered every phase above 9.** Documents and
issues written before that date cite **v1** numbers; decode them with the
[renumbering map in `roadmap.md`](./roadmap.md#renumbering-map-v1--v2). The
same-day congruence sweep updated all live PRDs, docs, and open issues — if
you find a stale v1 number anywhere, fix it against the map rather than
guessing. Phases 0–9 were **not** renumbered.

Never cite a phase as a bare number in new writing — always **"Phase N
(Name)"** — so future re-sequencing can be swept mechanically.

The one live file-name mismatch today:

- **`phase-01-crm-operating-foundation.md` is superseded.** Its content became
  the current **Phase 8 — CRM Operating Foundation**
  ([`phase-08-crm-operating-foundation.md`](./phase-08-crm-operating-foundation.md)),
  after the earlier foundation phases (2–7) were inserted ahead of CRM depth.
  The `phase-01` file carries a SUPERSEDED banner and should not be built from.
- **The conceptual "Phase 1" slot (Source-of-Truth Ownership Matrix) has its
  own PRD file** —
  [`phase-01-source-of-truth-ownership-matrix.md`](./phase-01-source-of-truth-ownership-matrix.md)
  (ruled 2026-07-06, backed by
  [ADR-0001](../../adr/0001-asym-postgres-owns-crm-truth-twenty-retired.md)) —
  and is **not** the same thing as the tombstoned
  `phase-01-crm-operating-foundation.md`.

Every other groomed phase file number matches its conceptual phase. Roadmap v3
retains all v2 numbers (0–40) and adds 41–49; it does not renumber existing work.

## The roadmap (compact mirror)

The [roadmap](roadmap.md) master table and phase headings are canonical.
`python3 docs/prds/program-roadmap/tools/render-phases.py --check` verifies the
[phase inventory](../program-roadmap/phases.json) and the marked table below;
`--write` regenerates those two projections. These starting dependencies preserve
current owner floors; every consuming capability also needs its exact source proof.

<!-- phase-inventory:start -->

| Phase                                                                                                                  | Stable slug                       | Starting dependencies                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Planning state                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [0 — Baseline, Governance & Evidence](roadmap.md#phase-00)                                                             | `baseline`                        | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `PRD exists`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [1 — Source-of-Truth Ownership Matrix](roadmap.md#phase-01)                                                            | `ownership-matrix`                | 0                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `PRD exists` (ruled 2026-07-06)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [2 — Site, Locale & Currency Foundation](roadmap.md#phase-02)                                                          | `site-locale-currency`            | 1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `PRD exists` (epic #477)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [3 — Minimum Permission & Role-Scoped Projection Foundation](roadmap.md#phase-03)                                      | `permission-floor`                | 1, 2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `PRD exists` (epic #489)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [4 — Identity & Account-Claiming Foundation](roadmap.md#phase-04)                                                      | `identity-claiming`               | 2, 3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `PRD exists` (epic #503)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [5 — Public Website Runtime Contract](roadmap.md#phase-05)                                                             | `public-runtime`                  | 2, 3, 4                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `PRD exists` (epic #520)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [6 — Shared Communication Event Model](roadmap.md#phase-06)                                                            | `comms-event-model`               | 2, 3, 4, 5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `PRD exists` (epic #550)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [7 — Receipt & Statement Compliance Rules + Donor Identity/Credit Model](roadmap.md#phase-07)                          | `receipt-rules-credit`            | **4, 6, 3** (PRD C1–C3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `PRD exists` (epic #566)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [8 — CRM Operating Foundation](roadmap.md#phase-08)                                                                    | `crm-operating`                   | none (build-now core)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `PRD exists` (re-groomed 2026-07-07, ADR-0001; epic #587)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| [9 — Full CRM Depth & Relationship Graph](roadmap.md#phase-09)                                                         | `crm-depth-graph`                 | **4, 7, 3**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `PRD exists` (epic #604 + #605–#627)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [10 — Sensitive-Data Classification & Restricted-Ministry Safety Foundation](roadmap.md#phase-10)                      | `sensitive-safety`                | **3, 9**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `PRD exists` (grilled 2026-07-07; epic #628 + #629–#641)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [11 — Custom Fields & Custom Collections](roadmap.md#phase-11)                                                         | `custom-fields`                   | 9, 10, 3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `PRD exists` (epic #645 + #646–#664)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [12 — Full Role & Permission Configuration](roadmap.md#phase-12)                                                       | `permission-config`               | 3, 10, 11                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `PRD exists` (epic #665 + #666–#687)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [13 — Campaign, Designation, Contribution Ledger & Giving Cart](roadmap.md#phase-13)                                   | `contribution-ledger`             | 1, 2, 3, 4, 5, 7                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `PRD exists` (epic #690 + #691–#713)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [14 — Donor Credit Operations: Soft Credits, DAFs, Tributes & Matching Gifts](roadmap.md#phase-14)                     | `donor-credit-ops`                | 13, 7, 9                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `PRD exists` (epic #719 + #720–#741)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [15 — Offline Gift & Batch Entry](roadmap.md#phase-15)                                                                 | `gift-batch-entry`                | **13**, 14, 7                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `PRD exists (epic #758 + #759–#786)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [16 — Pledges & Recurring Commitments](roadmap.md#phase-16)                                                            | `pledges-commitments`             | **2, 3, 4, 5, 6, 7, 9, 10, 12, 13, 14, 15**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `PRD exists` (epic #793 + #794–#837; groomed-not-dispatched)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [17 — System Messages & Template Management](roadmap.md#phase-17)                                                      | `system-messages`                 | 6, 2, 3, 7                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `PRD exists` (epic #873 + #874–#905; groomed-not-dispatched)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [18 — Receipt & PDF Template System](roadmap.md#phase-18)                                                              | `document-templates`              | 7, **13**, 17                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `PRD exists` (epic #907 + #908–#961; #908–#910 closed, #911–#961 not dispatched)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| [19 — Year-End Statement Operations](roadmap.md#phase-19)                                                              | `statement-operations`            | 6, 7, 12, **13**, 14, 15, 17, 18                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `PRD exists` (epic #977 + #978–#1031; blocked/not-dispatched)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [20 — Accounting Exports & Reconciliation](roadmap.md#phase-20)                                                        | `accounting-exports`              | **2, 3, 4, 7, 12, 13, 14, 15**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `PRD exists` (implementation-ready 2026-07-27; not implemented)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [21 — Missionary Field Accounts & Support Balances](roadmap.md#phase-21)                                               | `field-accounts`                  | **1**, 3, 4, 6, **9, 10, 12**, 13, **15**, 17, 18, 20                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `PRD exists` (implementation-ready 2026-08-02; spec #1108; epic #1109 + lane epics #1110–#1120 + P21-01–P21-101 published and dependency-governed; not implemented; D1-D28 scope-frozen; D17/D27 activation requires certified Phase 29 opening-source private-byte custody and Phase 30 import-session staging; selected private-byte-bearing D10/D14/D18/D22/D24/D25/D28 and D26 package/lifecycle slices require their exact owner seams, while metadata/manual/feed paths remain separate; D28 requires Phase 29/30 only for its selected private-byte/bulk lane and otherwise weakens no owning-phase prerequisite) |
| [22 — Public Missionary & Project Page Workflow](roadmap.md#phase-22)                                                  | `public-ministry-pages`           | 5, 9, 10, **12**, 13, 3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `PRD exists` (implementation-ready 2026-08-14; spec [#1281](https://github.com/Asymmetric-al/core/issues/1281); P22-01–P22-41 / #1282–#1322 published with native blockers; #1282 sole child ready frontier; [OpenSpec](../../../openspec/changes/add-public-ministry-pages/proposal.md); D1–D27 scope-frozen; not implemented; activation requires certification of Phase 23 CMS, Phase 24 locale/domain, and Phase 29 media-custody/sanitization owner slices); original source PR remains unmerged; affected P25 consumers require accepted owner contracts and qualified producer implementation                     |
| [23 — CMS / Site Planner Dynamic Content Parity](roadmap.md#phase-23)                                                  | `web-studio-cms`                  | **2, 3, 5**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `PRD exists` (implementation-ready 2026-08-24; spec [#1339](https://github.com/Asymmetric-al/core/issues/1339); [OpenSpec](../../../openspec/changes/add-web-studio-cms/proposal.md); D1–D36 scope-frozen; not implemented); original source PR remains unmerged; affected P25 consumers require accepted owner contracts and qualified producer implementation; P10/P12/P22 are required consumer/safety seams, not blanket core merge gates (clarified 2026-09-16, #1340 at db7a5e5)                                                                                                                                   |
| [24 — Full Multi-Site, Language & Currency Management](roadmap.md#phase-24)                                            | `multi-site-management`           | 2, 5, 13, 20, 23                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `PRD exists` (implementation-ready 2026-09-01; spec [#1431](https://github.com/Asymmetric-al/core/issues/1431); [OpenSpec](../../../openspec/changes/add-multi-site-management/proposal.md); tickets [#1432–#1557](https://github.com/Asymmetric-al/core/issues/1432) published and dependency-governed; P24-01/#1432 sole ready frontier; 125 successors blocked; D1–D18 and D57–D84 scope-frozen; D19–D55 preserved cross-phase evidence; D56 deferred; not implemented); original source PR remains unmerged; affected P25 consumers require accepted owner contracts and qualified producer implementation           |
| [25 — Donor Dashboard Depth](roadmap.md#phase-25)                                                                      | `donor-portal-depth`              | Baseline/start: 3, 4, 6, 7, 13.<br>Before affected consumer dispatch: exact P9, P10, P12, P14, P16, P17, P18, P19 and P22–24 producers from S04/S06 require final accepted contracts plus implemented, qualified owner seams. Q25 also requires the bounded P28/P12 guest-recipient projection and P32 external-enrollment exclusion before dispatch; neither whole future phase is a prerequisite. P22–24-dependent and Q25 consumers remain not dispatch-ready until their exact producer gates pass. Unaffected safe slices remain independent. | `PRD exists` (spec #1563; Q01–Q29 ratified, Q30 accepted; scoped source-owner prerequisites; not implemented; 88 native implementation issues #1565–#1652 under #1563; no blanket dispatch readiness)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [26 — Support Hub & Conversation Management](roadmap.md#phase-26)                                                      | `support-hub`                     | 6, 3, 4, 9, 17; 23 (selected lanes)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `PRD exists` — [ratified specification #1656](https://github.com/Asymmetric-al/core/issues/1656); D1–D40 complete, including D27-C and D29-X01; 4 native index issues #1658–#1661 and 199 implementation leaves #1662–#1860 under #1656; implementation and release proof outstanding                                                                                                                                                                                                                                                                                                                                    |
| [27 — Donor Development & Portfolio Management](roadmap.md#phase-27)                                                   | `donor-development`               | **9**, 3, 6, 13                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `PRD exists` ([specification](phase-27-donor-development.md), [#1992](https://github.com/Asymmetric-al/core/issues/1992); D1–D30 settled; implementation issues published; not implemented)                                                                                                                                                                                                                                                                                                                                                                                                                              |
| [28 — Missionary Workspace Depth & Support-Raising CRM](roadmap.md#phase-28)                                           | `missionary-workspace-depth`      | 9, 13, 16, 6, 3, 27                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | formal Phase 28 specification; source qualification and implementation pending                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [29 — File Manager & Document Management](roadmap.md#phase-29)                                                         | `files-documents`                 | 3, 9                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | PRD exists ([full specification](phase-29-files-documents.md), AL-2429; Q01–Q67 fully ratified; implementation and source/native/provider/user qualification pending)                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [30 — Imports & Migration Tools](roadmap.md#phase-30)                                                                  | `imports-migration`               | 9, 13, 11, 29, 4, 3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `PRD exists` ([specification](phase-30-imports-migration.md), [#2543](https://github.com/Asymmetric-al/core/issues/2543); Q1–Q21 founder-ratified; implementation issues published; implementation, source qualification and activation pending)                                                                                                                                                                                                                                                                                                                                                                         |
| [31 — Platform API, Webhooks & Connector Framework](roadmap.md#phase-31)                                               | `platform-api`                    | 1, 3, 4, 6                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `PRD exists` ([specification](phase-31-platform-api.md), [#4227](https://github.com/Asymmetric-al/core/issues/4227); D1–D24 founder-ratified 2026-12-31; [OpenSpec](../../../openspec/changes/add-platform-api/proposal.md); tickets [#4230](https://github.com/Asymmetric-al/core/issues/4230)–[#4324](https://github.com/Asymmetric-al/core/issues/4324) published and dependency-governed; D7 holds ministry-brought programs until a watched ministry job; implementation, source qualification and activation pending)                                                                                              |
| [32 — Mailchimp / Newsletter Sync with Suppression Handling](roadmap.md#phase-32)                                      | `newsletter-sync`                 | 6, 3, 4, 9, 17 (native org campaigns); 28, 31 (optional Mailchimp external sync)                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | roadmap scope adopted (decoupled 2026-11-30, ADR-0245); phase grooming/qualification required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [33 — Reporting & BI / Report Studio](roadmap.md#phase-33)                                                             | `reporting-bi`                    | 9, 13, 7, 6, 3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | roadmap scope adopted; phase grooming/qualification required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [34 — Configurable Automation & Workflow Engine](roadmap.md#phase-34)                                                  | `workflow-engine`                 | 9, 11, 12, 29, 17, 6                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | specification adopted; independent CORE qualification pending                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [35 — Spark-Style Contribution Triggers](roadmap.md#phase-35)                                                          | `contribution-triggers`           | **34**, 13, 6, 3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | roadmap scope adopted; phase grooming/qualification required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [36 — Peer-to-Peer & Advocacy Campaigns](roadmap.md#phase-36)                                                          | `p2p-campaigns`                   | 5, 9, 13, 25, 3, 22                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | roadmap scope adopted (shared CRM groups & unified portal 2026-11-30, ADR-0245); phase grooming/qualification required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [37 — Event / Opportunity Workflows & Group Management](roadmap.md#phase-37)                                           | `events-groups`                   | 5, 9, 13, 6, 29, 34 (plain registration); 36 (optional P2P trip fundraising)                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | roadmap scope adopted (plain registration decoupled 2026-11-30, ADR-0245); phase grooming/qualification required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| [38 — Member Care, Crisis & Restricted-Ministry Operations](roadmap.md#phase-38)                                       | `member-care-ops`                 | 10, 3, 4, 9, 29                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | roadmap scope adopted; phase grooming/qualification required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [39 — Mobile, Low-Bandwidth & Conflict-Safe Field Experience](roadmap.md#phase-39)                                     | `field-first-ux`                  | 3, 4, 9, 28                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | roadmap scope adopted (native mobile for offline 2026-11-30, ADR-0244); phase grooming/qualification required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [40 — Data Stewardship, Global Search & AI Operator Workbench](roadmap.md#phase-40)                                    | `data-stewardship-ai`             | 3, 4, 8, 9, 13, 30, 31, 33                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | roadmap scope adopted (amended 2026-11-30, ADR-0240/0241); phase grooming/qualification required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| [41 — Mobilization, Applications & Onboarding](roadmap.md#phase-41)                                                    | `mobilization-onboarding`         | 34 CORE (inherits exact source floors)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | specification adopted (unified portal 2026-11-30, ADR-0245); binding/qualification gates open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [42 — Web Studio Hybrid Authoring & Governed Web Development](roadmap.md#phase-42)                                     | `web-studio-hybrid-authoring`     | 12, 23, 24                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | amended 2026-11-30 (ADR-0243: declarative visual only + Unified Tenant Brand Theming; custom TSX dropped); qualification gates open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [43 — Governed SMS Messaging & Channel Activation](roadmap.md#phase-43)                                                | `sms-channel-activation`          | 6, 12, 17, 31 (minimum)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | specification adopted; binding/qualification gates open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [44 — Enterprise Sign-In & Directory Integration](roadmap.md#phase-44)                                                 | `enterprise-identity-integration` | 4, 12, 31 (minimum)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | specification adopted; binding/qualification gates open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [45 — Commercial Billing, Tenant Lifecycle & Production Safety Foundation](roadmap.md#phase-45)                        | `commercial-production-readiness` | 2, 3, 4, 6, 13, 17, 29, 31                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | founder-ratified 2026-11-30 (ADR-0245, #2914); pre-launch specification & implementation required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [46 — Self-Serve Tenant Signup, Charity KYB & Automated Domain Provisioning](roadmap.md#phase-46)                      | `self-serve-onboarding-domains`   | 2, 4, 17, 24, 45                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | founder-ratified 2026-11-30 (ADR-0245, #2914); post-launch growth scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [47 — Multi-Currency Missionary Goals & Local-Currency Field-Expense FX](roadmap.md#phase-47)                          | `multicurrency-field-fx`          | 2, 13, 20, 21, 28                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | founder-ratified 2026-11-30 (ADR-0245, #2914); post-launch growth scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [48 — International Tax Packs (UK Gift Aid, Australia DGR) & GDPR Art. 20 Individual DSAR Export](roadmap.md#phase-48) | `international-tax-dsar`          | 7, 18, 19, 29, 45                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | founder-ratified 2026-11-30 (ADR-0245, #2914); post-launch growth scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [49 — Native Fund Accounting](roadmap.md#phase-49)                                                                     | `native-fund-accounting`          | 7, 12, 13, 20                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | founder-ratified 2026-12-22 (ADR-0246, #3551); specified in `add-native-fund-accounting-ledger`; implementation required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

<!-- phase-inventory:end -->

## Cross-phase dependency lanes

Lanes overlap in time. Phase numbers identify stable scope; prerequisites
and exact source gates determine starts. Phase 41 follows Phase 34 CORE in
priority. Phase 42 is independent of Phases 34, 40 and 41; visual publishing
does not wait for Git.

- Foundations and governance: Phases 0–7.
- CRM and safety: Phases 8–12.
- Giving and finance: Phases 13–21 and 49.
- Public web and content: Phases 22–24 and 42.
- Engagement and stewardship: Phases 25–28.
- Data, documents, integration and reporting: Phases 29–33.
- Workflows and advanced operations: Phases 34–41.
- Extended channels and enterprise access: Phases 43–44.
- Commercial readiness, before onboarding paying external organizations: Phase 45.
- Growth, after launch: Phases 46–48.

CORE never depends on all domain packs or FULL. Phase 31's connection foundation
never depends on SMS or enterprise identity consumers. Native email remains
independent of SMS. Capability gates keep missing functionality explicitly
incomplete without blocking unrelated qualified native behavior.

**Firm, locked dependencies** (from
[`phase-00-baseline.md`](./phase-00-baseline.md), do not reorder around them):
CRM foundation precedes CRM depth, custom fields, and anything reading CRM
relationships — with the ADR-0001 softening of Phase 8 → Phase 9: "CRM
foundation" here means the Asym system-of-record plus the Phase 4 isolation
plumbing and the Phase 7 party spine, **not** the Phase 8 operating layer;
the giving pipeline (Phase 13) precedes offline batch (15), pledges (16),
receipt/statement **rendering and operations** (Phases 18–19), and exports
(20) — note the **rules-first inversion**: the receipt/statement _rules_
foundation (Phase 7) comes _earlier_ than the ledger, and the ledger is later
built to produce the gift facts those rules evaluate; **the automation engine
(Phase 34) precedes contribution triggers (Phase 35).**

## Guardrails for issue and ticket generation

Before creating issues or tickets, check:

- What phase is this work part of? Which earlier phases does it depend on?
- Which **later** phases must not be blocked by this decision?
- Which product surface owns it? Which `packages/*` / API layer owns the
  business logic?
- Does it touch **source-of-truth ownership**? **permission/projection**
  policy? **identity/account linking**? **donor/missionary privacy**?
- Does it touch **money, receipts, statements, accounting, or taxes**?
- Does it touch **public/authenticated** boundaries?
- Does it touch **communication preferences, suppressions, or exports**?
- Does it create a **new provider dependency**?
- Does it need **evidence, tests, an ADR, or OpenSpec updates**?

> **Shared-contract warning:** if a ticket creates logic that a later phase will
> also need, prefer a shared `packages/*` / API contract over an app-local
> shortcut. App-local shortcuts in a foundation phase become the refactors of a
> later phase.

## Surface ownership reminder

| Surface / system         | Owns                                                                                                                                  | Must not become                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| **Mission Control**      | Staff/admin operations, CRM depth, finance, reports, workflows, settings                                                              | A thin wrapper around providers                   |
| **Public Website**       | Public ministry presence, storytelling, public giving entry points                                                                    | A staff or donor operations surface               |
| **Donor Portal**         | Donor self-service: receipts, statements, recurring gifts, profile/preferences                                                        | A staff CRM or finance console                    |
| **Missionary Workspace** | Support-raising, partner stewardship, tasks, updates, authorized public-page submissions                                              | A second Mission Control                          |
| **Payload / Web Studio** | Public content, page structure, drafts, publish/version state, media                                                                  | Source of CRM, giving, receipt, or identity truth |
| **CRM (Asym Postgres)**  | Operational relationship truth — the CRM system of record ([ADR-0001](../../adr/0001-asym-postgres-owns-crm-truth-twenty-retired.md)) | A provider console or a second source of truth    |
| **Stripe**               | Payment provider                                                                                                                      | Donor identity or receipt-rule source of truth    |
| **Resend / Mailchimp**   | Communication providers                                                                                                               | CRM or communication-history source of truth      |
| **Inngest**              | Job runner and workflow execution infrastructure                                                                                      | Workflow/process truth                            |
| **Storage provider**     | File bytes                                                                                                                            | File metadata, permissions, or audit truth        |

## Tracking, evidence & open questions

- **Phase 26 specification complete; implementation unshipped.** D1–D40,
  including D27-C and D29-X01, are fully ratified in the
  [Phase 26 specification](./phase-26-support-hub-conversation-management.md)
  and [specification #1656](https://github.com/Asymmetric-al/core/issues/1656).
  The [roadmap scope](./roadmap.md#phase-26--support-hub--conversation-management-support-hub)
  now summarizes that contract rather than reopening its decisions. The selected
  Phase 23 Help/contact/form and Public Guidance lanes require their exact
  owning-phase qualification before activation; core inbox/work/CRM and
  Support-owned Internal Staff guides retain separate prerequisites. Full
  authorization, lifecycle, UX, migration, provider and capacity release evidence
  remains required; this planning status is not runtime proof.

- **Roadmap v2 adopted 2026-07-07.** The phase architecture (41 phases, 0–40,
  seven lanes) and the v1→v2 renumbering live in
  [`roadmap.md`](./roadmap.md). Any pre-2026-07-07 document or issue citing a
  phase number above 9 uses v1 numbering — decode via the roadmap's map.

- **Resolved (2026-07-06) — the "Phase 1" Source-of-Truth Ownership Matrix now
  has a PRD.**
  [`phase-01-source-of-truth-ownership-matrix.md`](./phase-01-source-of-truth-ownership-matrix.md)
  records — per record type — which system owns the truth, who may write it,
  who wins a conflict, and how a divergence is repaired, backed by
  [ADR-0001](../../adr/0001-asym-postgres-owns-crm-truth-twenty-retired.md)
  (Asym Postgres owns all CRM truth; Twenty CRM is retired as a product
  dependency). OpenSpec `platform-boundaries` and the matrix "Owning surface"
  column remain binding; the ownership matrix is now the per-record-type
  authority they pointed toward. **Standing rule:** any phase introducing a
  new record type extends the ownership matrix in the same PRD.

- **Phase 8 was re-groomed 2026-07-07 (#603 complete).** ADR-0001 withdrew the
  Twenty write-enable spine, so Phase 8 is reframed from "safely open the first
  write to a provider" to the **CRM Operations Observability & Data-Health
  Foundation**: a read-only `/crm/operations` windowpane, escalation over the
  shipped Inngest recovery machinery (it does **not** fork a second healer),
  alert routing (Sentry + the Phase-6 seam), and the CRM data-health **catalog**
  that Phase 40 builds its stewardship product on. The write gate,
  provider-idempotency, reactive pause, kill-switch, and Notes write-enable are
  **withdrawn**, and their runtime removal merged through #1325 on 2026-08-19.
  Dependencies softened: the build-now core
  has **no hard prerequisite** (it observes Asym's already-shipped runtime + the
  Phase-4 merge count); Phase 6 gates the emailed-alert path and Phase 9 gates
  the reserved party-graph-health sockets + the one reserved re-projection heal.
  Issues re-scoped 2026-07-07: epic #587 + #588/#589/#592/#593/#595/#596/#597/
  #600/#601 re-scoped; **#590/#591/#594/#598 closed** (write-enable withdrawn;
  #598 folded into #602); #599 already closed. The earlier ADR-0001 cleanup
  filing (#602; #466–#476 closed as superseded) is historical; current
  repository retirement is complete, while external cleanup proof remains
  separately tracked. Grill log: scratchpad
  `phase8-regroom-grill.md`.

- **Phase 7 is a cross-cutting foundation.** It owns not just receipt/statement
  compliance rules but the **donor identity/credit model** (party graph,
  households, organizations, soft credits, DAF, tribute, matching). Later phases
  **consume, not re-derive** it: Phase 9 (CRM depth) builds on the Phase 7 party
  tables; Phase 14 (donor credit operations) builds on the Phase 7 credit
  model; Phase 18 alone renders/stores exact artifacts from approved facts,
  while Phase 19 freezes source-authoritative populations, applies only bounded
  pre-release participation, and operates statement runs. Do not
  re-model those concepts in a later phase.

- **Phase 19 is a source-authoritative bulk-operations consumer, not a second
  receipt or statement engine.** Phase 7 owns the legal donor, eligibility,
  facts, coverage, and correction effect; Phase 13 owns posted money; Phase 14
  owns recognition; Phase 18 owns exact generated-document identity, artifact,
  currentness, access, and records; and Phase 17/6 own message preparation,
  transport, and delivery evidence. Phase 19 alone owns the immutable Run
  Preflight, purpose-pinned Statement Run and Run Items, bounded participation,
  release and control fences, recipient-operation coordination, physical
  fulfillment, operational completion, and the PII-minimized Run Evidence
  Record. Its Year-End Operations workspace is a rebuildable projection, never
  another authority.

- **Spark-style contribution triggers are confirmed separate (Phase 35).** The
  parity matrix tracks Spark triggers (area #25) as distinct from the automation
  engine (area #24), and Phase 0 locks "automation engine precedes contribution
  triggers." **Remaining open question:** the exact boundary between the general
  workflow engine (Phase 34) and gift-specific triggers (Phase 35) — whether
  Phase 35 is a thin trigger catalog on top of Phase 34 or a distinct surface.
  The matrix keeps this open too (area #25, _"relationship to #24"_). Resolve
  when Phase 34 is groomed.

- **PR #465 review tracking gaps** — these are **matrix/evidence tracking
  concerns, not phase-sequencing concerns**; future agents should not confuse
  them with implementation readiness:
  1. _Child sponsorship out-of-scope row_ — **already present** in
     [`parity-matrix.md`](./parity-matrix.md) (status grid + detail block), so
     this gap is addressed.
  2. _Lane 2 live-confirmation ownership_ — the human-only live check has a
     named accountable owner (the platform owner/founder, per
     [`phase-00-baseline.md`](./phase-00-baseline.md) task 0A-4), but every
     matrix `Live?`/`Confirmed?` cell stays `unconf`/`No` until that check runs.
     Clearer per-area Lane 2 tracking in the matrix remains an open follow-up.

- **Phase 27 (Donor Development & Portfolio Management; v1 Phase 33, added
  2026-07-06)** — a **beyond-parity differentiator**: SiteStacker has no
  moves-management or portfolio product (verified against the training docs),
  so this row carries no parity-matrix obligation; RE NXT / Salesforce
  Nonprofit Cloud establish the large-org expectation. Three-object domain
  when groomed: portfolio assignments (= Phase 9 staff-assignment edges,
  portfolios derived from active edges), pipeline enrollments carrying
  cultivation stage, and ask/proposal records tied to Phase 13
  campaigns/designations. Missions inversion supported: org-level rep
  portfolios (churches + major donors) **and** missionary-level
  support-raising pipelines. Phase 27 also owns **engagement scoring**
  (previously unowned). Phase 9 reserves for it: the staff-assignment
  edge-type family (roles as data: donor_rep / regional_rep / church_relations
  / mobilizer), the header owner-chip contract (N role-qualified assignees +
  one primary, reading edges only), a hidden record-tab socket + an Overview
  cultivation/next-ask socket, and the guardrail that **cultivation stage is
  never a record lifecycle status and asks are never edges or custom fields**.

- **Staff-side payment methods — disposition settled 2026-07-06** (SiteStacker's
  record-level Payment Methods tab, decomposed compliantly): the **read-only
  instruments panel ships in Phase 9** (brand/last4/expiry/default via Stripe —
  explicitly non-sensitive metadata, zero PCI impact); a **"request payment
  method update" secure-link action socket** (setup-mode Checkout / billing-
  portal deep link, sent + audited via the Phase 6 seam) lights up with Phase 6;
  **phone gifts (Phase 15 — Offline Gift & Batch Entry) run two lanes** — the
  **primary** card lane is the **native embedded Stripe Payment Element keyed
  by staff** (SAQ-A) + **server-confirm MOTO**, with the Stripe-hosted
  secure-link as the **fallback** (phone-ACH rides the TEL /
  Financial-Connections lane); **Phase 16 automatic recurring collection uses
  provider-owned payment fields and exact cohort bindings**. A fixed-total
  pledge never owns a payment instrument or executor; it may be fulfilled by
  posted gifts, including gifts from a separately authorized and explicitly
  linked recurring commitment. The **donor self-
  service wallet is Phase 25**. Phase 16 staff service may reuse only a
  provider-supported path after independent authority/instruction/
  authorization checks; recurring ACH is not silently treated as TEL. **Hard
  program guardrail: Asym never stores, logs, or processes raw card or bank-
  account details**—staff key into a Stripe-owned iframe this app embeds but
  cannot read, which **keeps** the platform's SAQ-A posture; a raw PAN never
  touches an Asym-rendered field or server.
  _(Amended 2026-07-11, Phase 15 (Offline Gift & Batch Entry) D4: the native
  embedded SAQ-A Element is now the primary phone-card lane and the hosted
  secure-link is the fallback — the earlier "send-secure-link by default /
  staff never key card data into any surface this platform renders /
  staff-keyed PANs would break SAQ-A" wording is superseded.)_

- **Do not present any later phase (9–40) as implemented or live.** Groomed
  PRDs through Phase 20 are planning contracts, not build proof. Phase 16 is
  marked `PRD exists` with epic #793 and children #794–#837; Phase 17 has a PRD
  plus blocked epic #873 and children #874–#905. Phase 18 has published epic
  #907 and children #908–#961; #908–#910 are closed and #911–#961 are open and
  not dispatched. Phase 19 has published epic #977 and children #978–#1031,
  all blocked/not dispatched. Phase 20 is implementation-ready but not
  implemented or dispatched. Phase 21 has approved epic #1109, lane epics
  #1110–#1120, and P21-01–P21-101; those tickets are published and
  dependency-governed, while no Phase 21 runtime is implemented. Phase 25 has
  the complete [specification #1563](./phase-25-donor-dashboard-depth.md), with
  adopted source-owner amendments and per-capability producer prerequisites
  stated in its dependency cell and Shared S04-S06; no feature implementation
  is claimed. P22-P24 consumer implementation is not
  dispatch-ready until its exact final producer contract is accepted and the
  required producer implementation is qualified. A specification readiness
  label does not waive this gate. Unaffected safe slices remain independent,
  and unresolved G01 blocks affected social activation. Q25 also requires its
  narrow P28/P12 guest-origin recipient-access and P32 external-enrollment
  exclusion extensions before consumer dispatch; full Phase 28/32 readiness is
  neither implied nor required. Their current table rows retain whole-phase
  future/unimplemented status.
  Phase 22 and Phase 23 also have adopted planning contracts under #1281
  and #1339, with D1–D27 and D1–D36 preserved respectively. Source-PR checks
  and ticket-frontier claims are dated publication evidence, not proof of
  implementation or current dispatch authorization.
  Published issue posture is not build proof, and only an explicit founder decision may
  dispatch additional work. The matrix's `Built?`
  cells marked `(v)` still need per-area
  code verification, and all `Live?` cells are `unconf`.

## Related documents

- [`roadmap.md`](./roadmap.md) — **Roadmap v3** (source of truth for phase
  architecture): full table with slugs and soft dependencies, the v1→v2
  renumbering map, dependency lanes and parallelism, and per-phase scope
  sections for every phase.
- [`README.md`](./README.md) — program charter, scope, guardrails, sequencing.
- [`parity-matrix.md`](./parity-matrix.md) — the 25-area inventory (tracking
  source of truth), with per-area `Built?/Live?/Confirmed?`.
- [`phase-00-baseline.md`](./phase-00-baseline.md) — the Phase 0 plan,
  definition of done, provisional order, and locked dependencies.
- [`phase-01-source-of-truth-ownership-matrix.md`](./phase-01-source-of-truth-ownership-matrix.md)
  — the Phase 1 ownership ruling (system of record per record type) and the
  Twenty retirement record.
- [`docs/adr/0001-asym-postgres-owns-crm-truth-twenty-retired.md`](../../adr/0001-asym-postgres-owns-crm-truth-twenty-retired.md)
  — the keystone decision: Asym Postgres owns all CRM truth; Twenty CRM is
  retired as a product dependency.
- Phase PRDs: [`phase-02`](./phase-02-site-locale-currency-foundation.md),
  [`phase-03`](./phase-03-minimum-permission-role-scoped-projection-foundation.md),
  [`phase-04`](./phase-04-identity-account-claiming-foundation.md),
  [`phase-05`](./phase-05-public-website-runtime-contract.md),
  [`phase-06`](./phase-06-shared-communication-event-model.md),
  [`phase-07`](./phase-07-receipt-statement-compliance-and-donor-credit.md),
  [`phase-08`](./phase-08-crm-operating-foundation.md),
  [`phase-09`](./phase-09-full-crm-depth-relationship-graph.md).
- OpenSpec: `openspec/specs/platform-boundaries/spec.md`,
  `platform-surfaces/spec.md`, `platform-product-intent/spec.md`, and
  `openspec/changes/sitestacker-parity/`.
- Root `CONTEXT.md` — the durable product glossary.
