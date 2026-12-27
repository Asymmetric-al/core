# Phase 18 — Receipt & PDF Template System: One Governed Facts-to-Artifact Product

## Status

**PRD exists; epic #907 and children #908–#961 are published.** #908–#910 are
closed; #911–#961 remain open and are not dispatched. This planning contract does not itself
authorize further dispatch, implementation, or schema changes, and issue status
never proves that implementation exists.

**Decision authority:** Phase 18 `/grill-with-docs` D1-D17, ratified by Conrad on 2026-07-20 and 2026-07-21. D17 is controlling wherever earlier language mentioned legacy/foreign import, migration, compatibility, preservation of prototype paths, or a legacy runtime. D1's narrow versioned Asym-native semantic-template package remains authoring portability only and never becomes a cutover/runtime path.

**Companion contracts:**

- [Phase 18 executable purpose and authority manifest](./phase-18-document-purpose-authority-manifest.md)
- [Phase 18 renderer qualification protocol](./phase-18-renderer-qualification-protocol.md)
- [Phase 18 decision-to-test traceability](./phase-18-decision-test-traceability-2026-07-21.md)
- [Phase 18 primary-source and legal research evidence](./phase-18-receipt-pdf-template-system-research-evidence.md)
- [Phase 18 cross-PRD and cutover congruence](./phase-18-cross-prd-congruence-2026-07-21.md)

> **Controlling Phase 19 statement-operations amendment (2026-07-24).**
> Phase 7/applicable source packs own the exact Statement Subject,
> eligibility, immutable facts/exclusions, correction effect, issuance, and
> prospective exact-issuer receipt plan. Phase 19 owns tenant-authorized
> participation, Run Preflight, frozen population, runs/items, cutoffs, and
> late-fact coordination. Phase 18 owns only the admitted document purpose,
> generation lifecycle, logical-document lineage, and exact artifact; it cannot
> infer or override source or run truth. The optional
> `giving.summary.informational@1` purpose is Phase 19's default-Off **Support
> overview — Not a tax document**. Its direct-support facts remain sourced from
> Phases 7/13; its recognition sections render only from Phase 14's closed
> household-support/DAF-recommendation projection. It is operationally
> independent from every official document. Older generic "statement
> population" or mixed recognition language below is read through this split.

> **Controlling Phase 21 Field Account Support-statement amendment
> (2026-07-30).** Phase 21 D11 owns the immutable Support Cycle Close,
> Integrity Manifest, covered Field Account Occurrences, opening and
> closing Field Account balances, correction meaning, scope, and ISO currency.
> Phase 21 D12 owns the exact Field Account Support Statement Approved Data
> View, eligibility, recipient meaning, and prospective D9 publication
> authorization. Phase 18 accepts only the resulting immutable Facts Package
> through `field_account.support_statement@1` and owns the one logical current
> accessible artifact and same-facts artifact successors. It never queries
> live Field Account history, invents a period, combines currencies, reruns a
> close, chooses a recipient, or changes financial meaning. This purpose is
> separate from donor year-end statements,
> `giving.summary.informational@1`, pledge statements, payroll, bank, and
> accounting artifacts. Retention never grants portal access. The purpose key
> is a reserved future additive contract during Phase 21 grooming; the current
> executable purpose catalog remains unchanged until Phase 21 implementation
> adds purpose-specific fixtures and certifies it through the existing Phase 18
> service. Global purpose certification and tenant D9 activation are separate
> gates.

## Problem statement

The repository currently has several incompatible prototypes:

- live donor receipt and annual-statement `.txt` downloads recomputed from mutable projections;
- a staged-gift hard-coded receipt email path;
- correction-time JSON snapshots that rerender on demand;
- a `gift_receipt_records` scaffold whose output is explicitly non-official; and
- mutable PDF Studio roots plus direct preview/render and Unlayer-compatibility paths.

None is a complete official-document authority. Together they create split-brain identity, mutable history, unclear legal truth, inconsistent authorization, accessibility uncertainty, and paths that could silently rerender a past document with current facts or branding.

Nonprofit staff nevertheless need a modern visual authoring experience, automated everyday acknowledgments, reliable batches, official Canadian receipting where deliberately activated, exact correction history, accessible documents, donor self-service, and clear recovery. The solution must provide that breadth while keeping legal, financial, recipient, delivery, and records truth in their proper owning domains.

## Solution

Build one clean canonical generated-document system from day one. It has one tenant-facing Document Studio, one structured template model, one facts-to-exact-PDF production boundary, one current-first document experience, and one exception-oriented repair surface.

The permanent pipeline is:

1. the owning source freezes authorized facts and, where applicable, issuance authority;
2. Phase 18 resolves one complete currently compatible publication;
3. one tenant-scoped idempotent Generation Request freezes every meaningful pin;
4. fenced render attempts produce one candidate through the one D3-qualified renderer;
5. final bytes are completed, validated, hashed, stored privately, read back, and atomically promoted;
6. users access those exact bytes through current authorization; and
7. Phase 17 prepares governed content referring to that exact artifact; Phase 6 owns recipient intent, consent, dispatch, provider outcomes, and communication history.

This phase removes rather than adapts the repository's non-production receipt, statement, snapshot, Unlayer, mutable-root, browser-production-data, hard-coded-send, live-text, and on-demand-render paths. There is no legacy/foreign conversion import, dual runtime, compatibility fallback, migration console, or manufactured history; only the D1 native authoring package is supported.

## Product outcomes

1. Staff use three destinations only: **Templates**, **Documents**, and **Batches**.
2. Donors and permitted missionaries see one logical document and one current authorized PDF action, never several technical copies.
3. Templates have broad safe visual freedom but cannot invent, calculate, suppress, or traverse protected truth.
4. U.S. everyday acknowledgments are automatic and complete within a bounded federal pack; uncommon duties become governed specialist obligations.
5. Canadian official receipting is absent for nonparticipants and becomes automatic for ordinary eligible cases only after one proof-gated exact-issuer activation.
6. Every ready artifact is the exact validated private bytes; open, download, print, resend, range access, correction, retention, and restore preserve that identity.
7. Single, API, scheduled, and batch generation use the same public application boundary and semantics.
8. Failures name one cause owner and one safe next action. Successful automatic recovery stays quiet.
9. The launch contains no legacy runtime or speculative generalized platform.

## Goals

- Consolidate every generated receipt, official statement, optional
  purpose-separated Support overview, Field Account Support statement, tribute
  notification, pledge statement, and approved custom document onto one
  canonical `pdf_*` bounded context.
- Define durable identity, authority, state, correction, access, retention, and evidence contracts before product code is written.
- Provide structured visual authoring that is fast for ordinary nonprofit staff, accessible without drag-and-drop, and safe by construction.
- Qualify at most one exact production renderer through a pre-registered production-shaped evidence contest.
- Produce one universally accessible canonical PDF and escalate the same artifact to an archival profile when the purpose requires it.
- Make tenant isolation, exact issuer scope, object authorization, idempotency, concurrency fencing, and private storage database/application invariants rather than UI conventions.
- Preserve clear ownership with Phases 7, 10, 11, 12, 13, 14, 16, 17, 19, 21, 29, and 38.

## Implementation decisions

1. **D1 — One Universal Document Studio:** official/tax, governed-business, and general/custom lanes share one product and kernel; tenant freedom remains bounded by immutable purpose authority, and native package portability creates only a destination-owned quarantined draft.
2. **D2 — Five durable authorities:** publication, Facts Package, Generation Request, optional source-owned issuance, and exact artifact stay distinct behind one request state machine and one calm timeline; attempts are subordinate and delivery remains external.
3. **D3 — One evidence-qualified renderer:** a pre-registered production-shaped contest may select at most one exact production winner; no hard-gate winner means rendering stays dark.
4. **D4 — One logical document and one current PDF:** accessible and archival obligations apply to the same exact bytes, with purpose-owned profile escalation, immutable history, and atomic currentness.
5. **D5 — Structured visual authoring:** flow-first semantic blocks, soft presence plus server CAS, protected truth, exact synthetic proof, and proportional independent review replace arbitrary HTML/code and hard locks.
6. **D6 — Approved Data Views:** broad useful typed facts, bounded roles/collections/conditions, and safety-live controls are supported without arbitrary record traversal, formulas, queries, or calculations.
7. **D7 — Code-owned jurisdiction packs:** one shared kernel uses separate immutable U.S. and Canadian packs selected only from verified issuer authority.
8. **D8 — Complete everyday U.S. acknowledgment:** common federal cases are native and automatic; uncommon duties become evidence-gated Specialist Document Obligations rather than disappearing or expanding into a universal forms engine.
9. **D9 — Short U.S. reference:** first issuance creates one opaque `ACK-XXXXX-XXXXX` locator and immutable `vN` publication history; the reference never grants access.
10. **D10 — Deliberate Canadian activation:** the complete everyday registered-charity pack is structurally absent until one exact issuer passes the finite federal/Québec, signer, serial, locale, custody, records, restore, and responsibility gates.
11. **D11 — One issuer-owned Canadian series:** `ca_r_v1` uses a short `R-` lifetime sequence with permanent nonreuse and accounted dispositions; an exact copy preserves serial/bytes and a true replacement receives a new serial citing the retained canceled predecessor.
12. **D12 — One protected signer authority:** one current signer and at most one ready successor use protected evidence/mark and exact-byte/shared-checkpoint integrity; no mandatory per-receipt Asym seal, tenant PKI, or generic signature product ships.
13. **D13 — Scanner-resistant exact-artifact access:** portal authorization and a selector-plus-fragment mailbox capability both reprove exact recipient/current lineage; inert reads reveal nothing and every protected response carries the exact no-store/no-transform headers.
14. **D14 — Purpose-owned records controls:** separate preservation floors and privacy ceilings, bounded contract options, monotonic holds, exact custody, Canadian closure proof, staged disposal, and restore suppression are exposed through one quiet records surface rather than a general records suite.
15. **D15 — Bounded whole-publication recovery:** configured inheritance is normal; before freeze the fixed code-owned recovery order is one compatible same-scope prior followed by one exact-locale permitted ancestor, and after freeze every retry preserves identical pins.
16. **D16 — Publish now plus one appointment:** immediate publication is primary; one optional future appointment pins candidate, approval, civil/UTC/time-zone-data evidence and resolves every cancel/publish/race explicitly.
17. **D17 — Clean pre-production replacement:** one canonical generated-document system has zero legacy runtime or migration product; a destructive cutover proceeds only after the environment gate proves there is no real production or irreplaceable reliance, otherwise work stops for re-grooming.

## Out of scope

- No general word processor, Canva clone, office collaboration suite, arbitrary HTML/CSS/JavaScript editor, formula engine, SQL/query builder, or CRM relationship explorer.
- No e-signature product, tenant PKI console, redlining, contract workflow, campaign/workflow builder, release calendar, or generic file manager.
- No renderer selector, dual-renderer production runtime, cross-engine retry, generic output graph, or renderer-specific tenant source.
- No tenant-authored legal rules, tax matrix, records DSL, arbitrary retention picker, eDiscovery suite, or delete-anything control.
- No Phase 17 email/message authoring or Phase 6 delivery engine and no Phase 19 population/run scheduler.
- No native launch claim for every U.S. federal/state form or every Canadian donee/regime.
- No legacy/foreign converter or importer, migration adapter, shadow read/write, compatibility view, alias layer, backfill, archive UI, or synthetic historical artifact. The D1 native semantic authoring package is the sole bounded portability exception.

## Authority hierarchy

When sources conflict, apply this order:

1. source-owned immutable facts, eligibility, legal recipient, money/ledger truth, correction effect, and optional issuance;
2. the immutable Document Purpose Contract and jurisdiction pack;
3. current safety/privacy/restricted-person/authorization policy;
4. the exact compatible Document Definition Publication frozen on the request;
5. the exact Facts Package and other frozen request pins;
6. the final stored artifact digest, length, object generation, and read-back evidence; and
7. derived UI projections, provider events, caches, search indexes, filenames, and operational dashboards.

Provider URLs, renderer status, email events, filenames, templates, staff selections, Sites, locale, currency, donor country, or storage metadata never establish legal or document truth.

## Dependencies and ownership

| Concern                                                                                           | Authority          | Phase 18 behavior                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Receipt/statement eligibility, legal donor, correction effect and issuance authorization/validity | Phase 7            | Consume exact immutable contract; never infer from render or send state                                                                                                                                |
| Generated-document public reference/serial allocation, nonreuse/disposition and artifact linkage  | Phase 18 D9/D11    | Allocate only after source authorization and admitted freeze; never invent eligibility, issuer, correction effect or validity                                                                          |
| Restricted worker/identity publication                                                            | Phase 10           | Apply alias/withholding/publication rules to every field, metadata value and route                                                                                                                     |
| Field identity, type, classification and egress eligibility                                       | Phase 11           | Reuse one catalog; add only audited `Available in documents` narrowing                                                                                                                                 |
| Capabilities, assignments and step-up                                                             | Phase 12           | Reauthorize every command/read; introduce no role engine                                                                                                                                               |
| Posted ledger and line-level money                                                                | Phase 13           | Render exact source facts; never recalculate or mutate                                                                                                                                                 |
| Tribute recognition/recipient/privacy                                                             | Phase 14           | Render source-selected recipient facts only                                                                                                                                                            |
| Pledge/commitment plan and fulfillment                                                            | Phase 16           | Render source-owned non-debt commitment truth only                                                                                                                                                     |
| Message wrapper, outbox, provider, communication history                                          | Phase 17 / Phase 6 | Phase 17 owns governed content and sender resolution; Phase 6 owns intent, consent, outbox, provider delivery/recovery and history; Phase 18 supplies exact artifact identity and never sends directly |
| Statement eligibility, Statement Subject, facts, coverage, receipt plan                           | Phase 7/source     | Consume exact immutable authority; never infer from tenant selection, household data, render, or delivery                                                                                              |
| Statement participation, Run Preflight, frozen population, cutoffs, runs/items, late-fact lane    | Phase 19           | Receive item-authoritative generation intents; no second run engine                                                                                                                                    |
| General files/custody future                                                                      | Phase 29           | Phase 18 owns generated-document identity and evidence; expose one provider-neutral custody port                                                                                                       |
| Donor-wide privacy case                                                                           | Phase 38           | Return document-specific outcome; never become privacy-request orchestrator                                                                                                                            |

## Repo anchors — REAL today versus FORWARD

### REAL today

- `packages/api/src/pdf-templates/native-adapter.ts` and `native.ts` expose direct native preview/render/migration behavior, including DocRaptor and Unlayer assumptions.
- `tests/unit/packages/api/pdf-studio-native-adapter.test.ts`, `pdf-studio-native-routes.test.ts`, and `pdf-template-native-migration.test.ts` test those prototype seams.
- `tests/e2e/admin-pdf-studio-legacy.spec.ts` asserts a legacy Unlayer editor.
- `packages/api/src/donor-portal/statements.ts` generates a live text download rather than an archived exact artifact. The receipt text download was retired on 8 December 2026.
- `packages/api/src/giving/receipt-record.ts`, `gift_receipt_records`, and `contribution_receipt_snapshots` do not provide the D1-D17 identity, current-head, final-byte, correction, tenant, or issuance contract.
- WP8b built live U.S. gift-receipt records: immutable `gift_receipt_facts`, a consecutive number per legal entity in `legal_entity_receipt_sequences`, and stored receipt files (`packages/api/src/receipt-files/`). Whether the Phase 18 cutover keeps, replaces or migrates them is an open owner question; until it is answered, the cutover must not remove them ([ADR-0033 amendment](../../adr/0033-canonical-generated-document-authorities-and-clean-cutover.md#2026-12-22-wp8b-built-us-gift-receipt-records)).
- Existing `pdf_templates`, versions, renders, artifacts, batches, and jobs are naming/domain evidence, not proof of the target runtime.
- `packages/api/src/admin/contribution-operations/actions.ts` demonstrates the useful established pattern of one business executor reused by single and bulk adapters.

### FORWARD, not live

- One product-level Generated Document service becomes the only production application boundary.
- The canonical `pdf_*` schema is rebuilt/hardened around immutable publications, requests, attempts, artifacts, heads, batches, appointments, access evidence, and records controls.
- All official/guided/custom purposes are registered in the companion manifest.
- Every interface becomes a thin authorized adapter to the same service.
- All prototype writers, readers, direct production render routes, text downloads, and Unlayer/native switching are removed before production.

Nothing in this PRD claims these forward elements are built or live.

## Canonical vocabulary

- **Document definition:** Stable tenant-owned design identity.
- **Draft:** Mutable CAS-protected semantic tree; never production authority.
- **Commit:** Immutable candidate plus complete dependency/proof graph.
- **Publication:** Immutable approved executable definition for future generation.
- **Publication head:** Server-resolved current publication for an exact tenant/environment/purpose/issuer/jurisdiction/scope/locale/class slot.
- **Approved Data View:** Immutable typed purpose-scoped semantic facts contract.
- **Facts Package:** Exact frozen values, source revision, policy fingerprint and digest supplied by the owner.
- **Generation Request:** One tenant-scoped idempotent orchestration intent with all meaningful pins.
- **Render Attempt:** Fenced append-only technical evidence subordinate to a request.
- **Issuance authorization/validity:** Optional source-owned decision that an official identity is required and valid, including exact issuer/recipient/coverage and correction/void/replace effect.
- **Document identity:** Phase 18 code-owned D9/D11 allocation of the U.S. acknowledgment reference or exact-issuer Canadian serial, its version/nonreuse/disposition evidence, and artifact linkage; never a substitute for source issuance authority.
- **Artifact:** Exact immutable validated private PDF bytes plus custody evidence.
- **Logical document:** Stable recipient-facing chain with at most one current eligible publication.
- **Copy:** Re-access or redelivery of exact current bytes; creates no version/serial.
- **Correction/replacement:** Source-authorized immutable successor; never overwrites predecessor evidence.
- **Delivery:** Phase 17 communication activity; separate from generation, issuance, access, and human reading.
- **Recipient authorization epoch:** Immutable interval binding the exact recipient/representative and accepted contact point.
- **Records Schedule Contract / hold / disposal:** Purpose-owned preservation/privacy/custody rules, monotonic protection, and verified end-of-life.

## Product information architecture

### Templates

The default list is purpose-first and shows title, purpose, scope/locale, current version, readiness, last change, scheduled successor where present, and one context action. A starter gallery is filtered by purpose, jurisdiction and locale. Copying a starter creates a tenant draft; system starters are never edited in place.

The editor has one compact top bar, a left **Pages / Structure / Add** rail, dominant page-aware canvas, and contextual inspector. The Managed Truth Rail explains **Owned by**, **Why managed**, **You can change**, and **Change at source**. The normal field picker shows only usable human-named facts with synthetic examples. Existence-sensitive forbidden facts are absent, not disabled clues.

Save states are exactly **Saving…**, **Saved**, **Offline — changes kept on this device**, and **Conflict needs review**. A local recovery copy is short-lived and bound to tenant/user/draft/schema/last server revision. Conflicts stop autosave and offer **Review changes** or **Make a copy**. There is no silent merge of protected/structural content and no CRDT platform.

**Exact PDF preview** uses the exact candidate pipeline and source-owned synthetic cases only, is watermarked **SAMPLE — NOT AN OFFICIAL DOCUMENT**, allocates no identity or serial, creates no donor history, and sends nothing. Checks group **Must fix**, **Review**, and collapsed **Passed**. Every issue names scenario, page, block, owner, consequence, and permanent fix.

Publishing defaults to **Publish now**. Standard changes may self-publish after proof. Protected changes require a different currently authorized person and step-up. The reviewer sees semantic/block-linked and production-rendered comparison, impact, and exact evidence; structural failure cannot be approved away. Restore always creates a new draft.

Native portability uses one versioned Asym semantic-template package, not HTML, PDF, provider JSON, or a legacy converter. Export includes the semantic graph and declared dependency identities/digests but no real donor data, secrets, generated artifacts, approval evidence, authorization grants, publication heads, operational history, or signer source assets. Import first produces an exact compatibility/loss report and, only after destination-tenant authorization, a destination-owned **Quarantined draft**. Nothing is silently dropped, mapped, trusted, proved, reviewed, or published; the ordinary destination proof/review/publication path remains mandatory. Unsupported foreign formats fail honestly rather than approximating content.

One optional **Schedule publication** path creates at most one immutable future appointment for that head. Its only fields are date, time, and named IANA time zone. The UI states current versus scheduled and what already-frozen work keeps. No scheduling question is shown to people who publish now.

### Documents

The list shows one row per logical document: human title/recipient, purpose, covered gift/period, one primary state, optional official qualifier, separate delivery qualifier, last activity, and one primary action. **Needs attention** is a saved filtered view, not a new subsystem.

The detail page presents a semantic HTML status/facts summary and one **View or download PDF** action. The HTML is not a second official document. Staff may also see **Send current copy**. Official identity, issue/correction date and currentness are clear; renderer, hashes, attempts and provider IDs stay behind permissioned **Technical details**.

One collapsed **History** timeline preserves correction/replacement/cancellation and evidence. Prior official artifacts are **Canceled/Replaced — do not use**, cannot be resent through normal actions, and need evidence permission to inspect. Missing current access never causes a rerender.

Failures use one of: **Fix source facts**, **Open template**, **Fix publication**, **Retry generation**, **Review validation or archive**, **Correct and replace**, **Review specialist follow-up**, or **Review/Retry delivery**. A generic retry or force-send is forbidden.

### Batches

Preflight freezes or identifies the exact source-owned item set/cutoff and reports **Ready**, **Already current**, **Excluded**, and **Needs attention**. It groups blockers by root cause before donor rows, hides zero-count categories, and never promises future serials.

The run is item-authoritative and derived as **Completed with issues** when mixed. Staff may generate ready items while blocked items remain uncreated/unnumbered where true. Retry targets eligible failed items only. Successful and ambiguous items never rerun blindly. Aggregate milestones use polite announcements; per-item noise is forbidden.

## Role-specific experience

| Role                       | May see/do                                                                                                                                                                                                                                              | Must not see/do                                                                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Template author            | Draft safe content/layout, use approved fields, preview/check, submit/publish standard work if capable                                                                                                                                                  | Protected source truth, arbitrary data paths, signer asset, serial controls, production donor data                                                                                                               |
| Protected reviewer         | Review exact candidate/evidence, approve/publish or approve/schedule after step-up                                                                                                                                                                      | Approve own protected work, waive structural blockers, edit during review                                                                                                                                        |
| Finance/receipt specialist | Official status, serial/correction/specialist evidence, exact current access, cause-owned repair                                                                                                                                                        | Raw bearer secrets, arbitrary recipient address, counter override, rerender history                                                                                                                              |
| Donor care/support         | Purpose-bounded current status, masked destination, fixed-destination resend, permitted exact download                                                                                                                                                  | Broad tax history, signer proof, storage URLs, token copy, arbitrary-address send                                                                                                                                |
| Donor                      | One current card/status and one authorized open/download action                                                                                                                                                                                         | Technical copies, internal attempts, specialist reasons, other recipients' documents                                                                                                                             |
| Missionary                 | Only purpose- and privacy-authorized summary/current status                                                                                                                                                                                             | Tax artifact/reference by default, donor address, signer/serial controls, delivery secret                                                                                                                        |
| Records/privacy admin      | See the controlling purpose, authority, dates, schedule version and explanation; choose a contract-permitted documented extension; place/release scoped holds; export custody/disposition evidence; complete Canadian custody offboarding when enrolled | Shorten a preservation floor, exceed a privacy ceiling without reviewed lawful basis, choose casual forever, set per-document timers, directly delete an official object, or expose records data for fundraising |
| Platform operator          | PII-minimal queue/integrity/cause evidence under scoped support authority                                                                                                                                                                               | Content access merely because operational metadata is visible                                                                                                                                                    |

## Domain and data model requirements

The exact physical schema is implementation-owned, but it MUST enforce the following logical records and constraints.

| Logical record                                                                                 | Required immutable/scoped fields                                                                                                                                                                                            | Required invariant                                                                                                           |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `pdf_document_definitions`                                                                     | tenant, purpose, root identity                                                                                                                                                                                              | Stable root; no executable mutable content                                                                                   |
| `pdf_document_drafts`                                                                          | tenant, definition, semantic schema, revision, author                                                                                                                                                                       | Expected-revision CAS; one current draft revision; server authorization                                                      |
| `pdf_document_commits`                                                                         | full semantic graph and dependency digests                                                                                                                                                                                  | Immutable candidate                                                                                                          |
| `pdf_document_publications`                                                                    | commit, purpose/view/locale/assets/fonts/profile/renderer/validation/review pins                                                                                                                                            | Immutable complete executable publication                                                                                    |
| `pdf_document_publication_heads`                                                               | tenant/environment/purpose/issuer/scope/locale/class, publication, epoch                                                                                                                                                    | One head per exact slot; server-only CAS                                                                                     |
| `pdf_facts_packages`                                                                           | tenant, source owner/key/revision, purpose/view version, policy epoch, exact typed facts/digest                                                                                                                             | Immutable; no renderer/source live query                                                                                     |
| `pdf_generation_requests`                                                                      | tenant, semantic idempotency key/fingerprint, publication/facts/purpose/profile/authorization/safety pins                                                                                                                   | Exact replay returns same request; changed reuse conflicts                                                                   |
| `pdf_render_attempts`                                                                          | request, attempt ordinal, fence/lease, stage/outcome/cause/evidence                                                                                                                                                         | Append-only; at most one effective claim; subordinate only                                                                   |
| `pdf_artifacts`                                                                                | request, digest, length, opaque object key, generation/version, validations/read-back/custody, shared audit-checkpoint pin/status/owner                                                                                     | Zero or one canonical artifact per request/profile; never overwrite; checkpoint delay never changes artifact truth or access |
| `pdf_logical_documents` / revisions / heads                                                    | tenant, purpose, issuer, recipient, coverage, current publication                                                                                                                                                           | At most one current eligible publication; immutable lineage                                                                  |
| `pdf_batches` / `pdf_batch_items`                                                              | tenant, frozen population/cutoff, publication graph, item identity/outcome                                                                                                                                                  | Item truth authoritative; unique request per item intent                                                                     |
| `pdf_publication_appointments`                                                                 | exact head/candidate/current-head expectation; civil minute, IANA zone, displayed offset, resolved UTC not-before instant and time-zone-data generation; immutable review evidence; optional explicit invalidation; outcome | One unresolved appointment per head; immutable supersession; ordinary reviewer offboarding does not erase completed approval |
| `pdf_recipient_authority_epochs` / grants / sessions                                           | tenant, recipient/contact evidence, epoch, purpose/document, expiry/revocation                                                                                                                                              | No mutable email lookup as authority; reprove every access                                                                   |
| `pdf_records_schedules` / bounded extensions / holds / disposition cases / suppression journal | purpose/jurisdiction/version/triggers/floors/ceilings/allowed extension options/custody/evidence; minimal proof allow-list only                                                                                             | Effective-dated; bounded options only; monotonic hold; no cross-domain cascade; restore replay; no PII-rich deletion log     |
| Canadian records-custody offboarding                                                           | exact tenant/issuer, closure mode, destination or restricted-custody agreement, history/hold preservation proof, actor/time                                                                                                 | Ordinary app access cannot end until one valid closure path completes; absent for nonparticipants                            |
| Canadian issuer/signer/serial authorities                                                      | tenant + exact issuer account + activation/signer/allocator epochs                                                                                                                                                          | Sparse opt-in; one active authority; nonoverlap; nonreuse; service-only commands                                             |
| U.S. specialist obligations                                                                    | tenant/gift/purpose/source policy/deadline/evidence/status                                                                                                                                                                  | Stable dedupe; closed outcomes; no dismiss/delete                                                                            |

Every key, FK, uniqueness constraint, query, cache key, job, search document, storage path, and export includes tenant and environment scope. Issuer-bearing relationships also enforce the exact issuer. Composite same-scope FKs, restrictive deletes, forced RLS where applicable, revoked direct writes, least-privilege service commands, and hostile cross-scope tests are mandatory.

## Application boundary and command/query contracts

All callers use one server-side Generated Document service. UI, API, scheduled work, Phase 19 runs, and repair tools are thin adapters.

### Commands

| Command                              | Required input                                                                                                                                       | Observable success                                                                                      | Fail-closed behavior                                                                                                  |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `commitDocumentDraft`                | tenant/actor, draft, expected revision                                                                                                               | Immutable candidate and comparison/proof target                                                         | Stale revision conflicts; no partial commit                                                                           |
| `exportDocumentTemplatePackage`      | tenant/actor, authorized definition/version, package schema version                                                                                  | Downloadable native semantic package plus dependency manifest                                           | No real data, secrets, artifacts, signer asset, authority, review, publication or operational state                   |
| `importDocumentTemplatePackage`      | destination tenant/actor, native package, expected package/schema compatibility                                                                      | Exact compatibility/loss report and destination-owned quarantined draft                                 | Foreign/unknown/tampered package, undisclosed loss, cross-tenant authority, or auto-publish rejects                   |
| `proveDocumentCandidate`             | candidate, synthetic fixture pack                                                                                                                    | Stored exact proof results and blocking findings                                                        | Any unknown required proof blocks readiness                                                                           |
| `publishDocument`                    | candidate, expected head, review evidence when required                                                                                              | Atomic head advance; prior publication retained                                                         | Failure leaves prior head unchanged                                                                                   |
| `appointDocumentPublication`         | ready candidate, expected head, civil minute/IANA zone/offset/resolved UTC/time-zone-data generation, immutable review evidence                      | One immutable pending appointment                                                                       | Invalid time/range/head/review blocks; no timer-only authority                                                        |
| `invalidatePublicationApproval`      | pending appointment, scoped security/governance authority, reason and evidence                                                                       | Append-only approval invalidation; appointment becomes **Needs attention**                              | Ordinary offboarding/permission change cannot invalidate; no deletion or silent replacement                           |
| `requestGeneratedDocument`           | tenant/actor/source intent, purpose, source facts identity, idempotency key                                                                          | Existing identical or one newly admitted frozen request                                                 | Different fingerprint under key is conflict; no identifier/artifact on blocked admission                              |
| `claimRenderAttempt`                 | request and fence                                                                                                                                    | One bounded lease                                                                                       | Stale/duplicate claim cannot finalize                                                                                 |
| `promoteArtifact`                    | exact attempt, validations, digest/length/object read-back, expected logical head                                                                    | One current artifact and append-only event                                                              | Any mismatch quarantines/blocks; no plausible fallback                                                                |
| `correctOrReplaceDocument`           | source-owned correction/issuance authorization and expected head                                                                                     | New linked request/artifact; atomic purpose-specific currentness                                        | Failed successor leaves prior state according to source policy; no overwrite                                          |
| `createDocumentBatch`                | frozen population/cutoff and publication graph                                                                                                       | Stable items and preflight counts                                                                       | Incompatible graph blocks before queue; item data issue stays item-local                                              |
| `retryEligibleItems`                 | batch and exact failed-item set                                                                                                                      | Same requests/pins retried                                                                              | Successful/ambiguous/ineligible item rejected                                                                         |
| `authorizeArtifactAccess`            | authenticated/grant context, logical document, requested range                                                                                       | Exact current authorized bytes/event                                                                    | Generic nonrevealing denial; no raw object URL                                                                        |
| `handoffArtifactForDelivery`         | exact current artifact and purpose-owned recipient/delivery intent                                                                                   | Phase 17 accepted handoff identity                                                                      | No direct send or artifact mutation                                                                                   |
| `transitionRecordsSchedule`          | reviewed successor contract, bounded impact set, expected prior version, effective date and qualified evidence                                       | Effective-dated successor plus idempotent recalculation cases; prior schedule/trigger evidence retained | Silent historical rewrite, indefinite obsolete rule, duplicate transition, or immediate mass deletion rejects         |
| `setDocumentRetentionExtension`      | purpose-contract option, expected schedule version, documented basis, tenant/actor scope                                                             | Audited bounded extension and recalculated disposition projection                                       | Floor weakening, unsupported option, unreviewed ceiling breach, forever, per-document timer, or direct delete rejects |
| `placeOrReleaseRecordsHold`          | scoped capability, basis/evidence/review/release                                                                                                     | Monotonic audited transition                                                                            | Review date never auto-releases; destroyed records cannot be falsely held                                             |
| `advanceDisposition`                 | stable case/lease/current schedule and object evidence                                                                                               | Next verified monotonic stage                                                                           | Partial failures remain repairable; never claim disposed early                                                        |
| `completeCanadianRecordsOffboarding` | activated issuer, expected records/hold versions, either verified destination-custody transfer or explicit restricted records-only custody agreement | Closure evidence retained and ordinary app access may end without stranding issuer/history/holds        | No cascade delete, unproved destination, lost hold, or nonparticipant row/work                                        |

### Queries

Queries return authorized projections only: template list/detail/checks/comparison; document list/detail/current artifact/history; batch summary/items/root causes; Canadian setup/readiness/serial register; the records-admin projection of controlling purpose, authority, dates, schedule version, permitted extension options, holds and custody/disposition evidence; and permissioned technical evidence. No query returns secret verifiers, raw storage URLs, real donor preview payloads, signer source files outside the protected context, or cross-tenant existence signals.

## End-to-end production sequence

1. Source owner resolves current tenant, issuer, recipient, purpose eligibility, coverage, facts revision, correction authority, and safety policy.
2. Phase 18 validates the exact Purpose Contract and Approved Data View, then assembles and hashes an immutable Facts Package.
3. The publication resolver applies configured assignment/inheritance, then the finite D15 compatible recovery policy if needed.
4. One admission transaction fences expected publication/safety/authority epochs and writes the immutable Generation Request or returns an existing exact replay.
5. Where the source contract authorizes and requires pre-render identity, the Phase 18 code-owned D9/D11 identity command allocates the U.S. reference or exact-issuer Canadian serial once after admission and records its nonreuse/disposition independently; the source retains issuance validity and correction authority.
6. A fair queue claims an attempt with lease/fence, compiles the semantic publication using only frozen facts/assets/fonts/locale, and invokes the one qualified renderer in a bounded no-network/no-ambient-file environment.
7. The system applies every authorized byte-changing finalization step, validates the exact final PDF, hashes it, writes a new opaque private object generation, and reads it back to confirm digest and length.
8. One transaction rechecks fences, links issuance where applicable, promotes the artifact/current head by CAS, and appends lifecycle evidence. No donor can access staged bytes.
9. Search/read projections update from authoritative records. Reconciliation repairs projections but never rewrites facts/artifacts.
10. Phase 17 receives the exact artifact identity for governed content, compiler and sender resolution. Phase 6 owns recipient intent, consent, preparation orchestration, outbox/submission, provider state, communication history, bounce and resend. Document Production owns neither delivery lifecycle nor communication history.

## Renderer evidence contest

The companion [Renderer Qualification Protocol](./phase-18-renderer-qualification-protocol.md) is the normative D3 charter, corpus, hard-gate, scoring, evidence and requalification contract. No renderer is selected by this PRD. Before renderer-dependent implementation can ship:

- pre-register and hash the charter, candidates/build/deployment, fonts/assets/options, open and held-back synthetic corpus, hard gates, scored criteria, equal remediation budget, validators, reviewers, resource measurements, tie-breaker, evidence format, and stop conditions;
- test the Prince-family deployment hypothesis and exact Typst 0.15.1 challenger; Chromium is preview/control only;
- require correct protected facts; 100+ page tables; headers/totals/page counters; Letter/A4; English/French, mixed RTL and CJK; embedded licensed fonts; fail-closed glyph handling; PDF/UA-1; required PDF/A-2a; reading order/table semantics; network/filesystem denial; deterministic behavior; isolation; idempotency; failure clarity; throughput/resource/cost evidence; and output readable by the full finalization/storage path;
- disqualify any candidate with a hard-gate failure before weighted scoring; and
- choose one exact production winner only if it passes. If neither passes, production artifact generation remains dark.

The losing dependency does not ship. Future replacement reruns the same or stricter contest and never recreates historical bytes.

## Jurisdiction behavior

The companion manifest is the executable case registry. Core product rules are:

- the verified legal issuer alone selects U.S. versus Canadian pack; donor address, Site, currency, locale, template, delivery, and staff choice cannot;
- ordinary staff never choose a legal/tax case;
- protected facts and wording are code-owned, versioned, and qualified-review-gated;
- a successful render never establishes eligibility, issuance, or donor delivery;
- U.S. product claims are bounded to federal acknowledgment support, not legal advice, universal tax compliance, or fifty-state compliance;
- Canadian support is absent until deliberately enrolled and fully proved for one exact registered issuer; and
- missing authority holds only the affected official purpose. Gifts, ledger work, non-tax confirmations, and unrelated documents continue.

## Accessibility and inclusive UX

The authoring product and all document surfaces MUST satisfy WCAG 2.2 AA. Acceptance includes keyboard/non-drag parity, visible and unobscured focus, semantic labels/headings/tables, text plus icon state, large primary touch targets, linked error summaries and inline errors, predictable focus, polite status announcements, 200%/400% zoom/reflow, forced colors, reduced motion, long locale expansion, RTL, and supported screen-reader/browser evidence.

The PDF canvas may remain intrinsically two-dimensional, but the Structure and Checks views provide a complete accessible alternative. A semantic HTML status/facts page always accompanies the one PDF action. The exact final PDF must pass machine validators and purpose/template-level human assistive-technology review. Automated profile flags never substitute for manual evidence.

## Security and privacy

- No raw HTML/CSS/JS, executable expression, arbitrary path, SQL/GraphQL, remote network, filesystem, or live record access reaches compilation/rendering.
- Preview uses source-owned synthetic data. An exact real-record test uses the ordinary authorized generation path and evidence lifecycle; it never becomes editor state/cache/sample.
- Rendering is isolated, resource-bounded, killable, no-network, and supplied only content-addressed frozen assets/fonts.
- Canonical objects are private, opaque, never reused/overwritten, encrypted in transit/at rest, and accessed only through current object authorization.
- Metadata, alt text, bookmarks, filenames, URLs, logs, traces, metrics, caches, exports, and validation errors obey the same privacy/restricted-identity policy as visible text.
- Every protected HTML, redirect, denial/error, full-PDF and range response sets `Cache-Control: private, no-store, no-transform, max-age=0`, `CDN-Cache-Control: no-store`, and `Vercel-CDN-Cache-Control: no-store`, plus `X-Content-Type-Options: nosniff`. PDF responses use a safe `Content-Disposition` and `application/pdf`; guest HTML/error responses use a restrictive first-party CSP with no third-party resource, analytics, or service worker. Every full/range request reauthorizes and binds to one object generation. A reference or mailbox capability is not identity proof. Effective deployed Vercel/CDN/browser behavior—not route-unit headers alone—is release proof.
- Staff operational visibility never implies document-content permission. All high-impact commands reauthorize actor capability and tenant/issuer scope server-side.
- Audit/observability data carries stable IDs, stage/cause codes, versions, counts, ages and timings—not donor values, bodies, secrets, raw provider errors, stack traces, or object URLs.

## Failure taxonomy and recovery

| Cause owner/stage            | Example                                                               | Automatic action                                                      | Staff outcome/action                                    |
| ---------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------- |
| Source facts/eligibility     | Missing legal donor, stale posted facts, ambiguous role               | None beyond safe re-evaluation                                        | **Needs attention — Fix source facts**                  |
| Publication compatibility    | Expected publication revoked/stale                                    | Before freeze, use one proved compatible whole publication if allowed | `Ready` quietly, or **Fix publication** if none         |
| Renderer/worker transient    | Timeout, bounded process crash                                        | Same-pin fenced retry                                                 | **Preparing**; no duplicate                             |
| Renderer/validation terminal | Missing glyph, clipped protected block, PDF/UA/PDF/A failure          | Quarantine exact attempt; no alternate renderer/publication           | **Review validation or archive** / template owner issue |
| Storage/finality             | Upload uncertainty, hash/read-back mismatch                           | Reconcile same object/request; never promote unknown                  | **Retry generation** only when safe; systemic alert     |
| Issuance/serial/signer       | Authority epoch changed after reservation                             | Source-owned disposition; no reuse                                    | **Review official receipt** / repair authority          |
| Access/privacy               | Recipient epoch revoked, object unhealthy                             | Revoke/deny immediately                                               | Honest unavailable/recovery path                        |
| Delivery                     | Resend/provider bounce/failure                                        | Phase 6 delivery retry only                                           | **Review/Retry delivery**; document remains unchanged   |
| Records                      | Hold/schedule conflict, partial disposal, restore suppression pending | Stop monotonic progression and reconcile                              | **Needs records review** / one records action           |

Automatic safe recovery is quiet. One root cause creates at most one grouped repair item with affected count and oldest age. There is no notification per item, raw provider dashboard dependency, generic retry, force publish, send anyway, downgrade, draft substitution, or history rerender.

The companion executable manifest owns the closed transition/command tables and stable service error codes. HTTP adapters MUST project those codes consistently: authentication/authorization/nonrevealing object absence as the established `401`/`403`/`404` boundary; revision/head/idempotency conflicts as `409`; validly shaped but incompatible input as `422`; accepted bounded asynchronous work as `202` with a stable Asym resource; tenant-scoped throttling as `429`; and genuine temporary service unavailability as `503`. Creation uses `201` only for a newly created durable aggregate, exact replay returns `200`, and no response exposes provider IDs or object URLs. Download routes use `200`/`206`/`416` correctly while preserving one authorized object generation.

## Reliability, scale and operations

- Queue and batch work are asynchronous, bounded, deadline-aware, backpressured, and fair across tenants. One large tenant or long statement cannot starve everyday receipts.
- Bounds for facts payload, collection rows, assets, pages, memory, timeouts, concurrency, throughput, storage, download, and cost come from the D3/production workload evidence charter. Unknown/unproved bounds block the affected path rather than being guessed.
- Claims use leases/fences and database time. Duplicate delivery, process death, lost acknowledgment, stale workers, failover and replay converge on one request/artifact outcome.
- Reconciliation detects stuck requests, attempt loops, orphan staging objects, missing/invalid heads, checksum/read-back drift, stale appointments, serial/coverage anomalies, access denials, overdue disposal/holds, queue starvation, and Phase 17 handoff divergence.
- Alerts are exception-only, PII-minimal, owner-scoped and tied to a runbook/repair action. Healthy batch or scheduled success does not create noise.
- Capacity/seasonal evidence covers year-end statements, Canadian batch issuance, simultaneous guest retrieval, range streaming, scanner amplification, renderer failure storms, retention batches, restore, and tenant fairness.

## User stories and independently verifiable acceptance

### US18-01 — Ordinary staff create a safe document design

As a template author, I want to start from a purpose-filtered template and compose a branded document with approved facts, so that I can understand and preserve protected truth without technical language.

- **Given** an eligible general or governed purpose, **when** I create a draft, **then** the editor exposes only permitted blocks/facts and no raw code/query surface.
- **Given** a managed block, **when** I select it, **then** I can understand its owner, reason and safe customization boundary but cannot remove protected meaning.
- **Given** keyboard-only or screen-reader use, **when** I add, move, configure and inspect every launch block, **then** the same result is possible without drag.
- **Given** a native Asym template package, **when** an authorized destination imports it, **then** staff receive an exact compatibility/loss report and a destination-owned quarantined draft that must pass ordinary proof/review/publication; no secrets, real donor data, generated artifacts, approval or source-tenant authority transfer and no import auto-publishes.

### US18-02 — Draft saving is truthful and conflict-safe

As a template author, I want safe autosave and explicit conflict handling, so that another session or a temporary connection loss cannot silently erase my work.

- **Given** two sessions edit the same revision, **when** one saves first, **then** the stale session enters **Conflict needs review** and cannot overwrite server state.
- **Given** temporary offline operation, **when** connectivity returns, **then** the bound local recovery copy is reconciled against the last acknowledged revision and never silently wins.

### US18-03 — Exact synthetic proof precedes publication

As a publisher, I want the exact production-shaped document pipeline proved with safe synthetic cases before release, so that donor data is never used as a test fixture and preventable failures do not reach recipients.

- **Given** a committed candidate, **when** proof runs, **then** every required synthetic ordinary/negative/maximum/locale/accessibility case uses the exact production-shaped compiler/renderer/profile without allocating identity, storing an official artifact, entering donor history, or sending.
- **Given** one required failure, **then** publication remains blocked and **Go to issue** identifies the exact block/source owner and fix.

### US18-04 — Protected publication requires proportional independent review

As a protected reviewer, I want high-impact changes independently reviewed without burdening ordinary safe changes, so that official truth is protected without creating approval bureaucracy.

- **Given** a protected impact, **when** its author attempts to approve, role-switches, or splits edits, **then** server-derived different-human review remains required.
- **Given** standard safe work, **when** proof passes, **then** an authorized author can publish without extra bureaucracy.
- **Given** CAS/reproof failure, **then** the prior publication stays current.

### US18-05 — Staff may appoint one proved future publication

As a publication manager, I want to publish immediately by default or deliberately appoint one fully proved future change, so that timing is clear without creating a release-calendar product.

- **Given** a ready candidate, **when** I schedule it, **then** I provide only date, time and named zone and see the exact consequence for current and frozen work.
- **Given** a time under five minutes, beyond five years, nonexistent DST time, or unresolved repeated time, **then** submission fails with a clear correction.
- **Given** a completed protected approval, **then** ordinary reviewer offboarding or unrelated permission change does not erase it; **given** an authorized security/governance invalidation, **then** append-only evidence moves the appointment to **Needs attention** and blocks activation.
- **Given** later time-zone rules materially reinterpret the approved civil time, **then** the stored UTC instant never moves and the appointment becomes **Needs attention** with a clear review action.
- **Given** staff try to publish a different candidate while one is scheduled, **then** the UI requires **Keep scheduled change** or **Publish now and cancel scheduled change** and never silently rebases the appointment.
- **Given** duplicate/late workers or a stale head, **then** at most one activation occurs; the prior compatible head remains or affected generation pauses with one repair item.
- **Given** unresolved transient activation failure after 24 hours, **then** no later surprise publication occurs.

### US18-06 — An ordinary U.S. gift acknowledgment is automatic

As a U.S. donor, I want a correct acknowledgment generated only after my gift is actually successful, so that the document truthfully reflects what the ministry received.

- **Given** one source-eligible posted gift, **when** the purpose request is admitted, **then** source facts select exactly one supported case and staff do not choose legal treatment.
- **Given** card/ACH processing rather than confirmed success, **then** no official acknowledgment is eligible.
- **Given** values below/at/above `$75` and `$250`, **then** gross versus eligible comparisons and no cross-gift aggregation match the versioned U.S. pack.

### US18-07 — U.S. noncash and recognition audiences remain truthful

As a finance specialist, I want noncash acknowledgments and recognition messages to use the correct recipient and value boundaries, so that tax documents neither overstate value nor reach the wrong audience.

- **Given** an eligible U.S. noncash/stock/digital-asset gift, **then** the PDF describes property and cannot expose donor-facing/internal value through any channel or metadata.
- **Given** DAF/pass-through/tribute/employer/missionary relationships, **then** only the legal source receives the acknowledgment and other recipients receive only purpose-approved non-tax recognition.
- **Given** QCD, **then** its separate acknowledgment never enters ordinary deductible totals.

### US18-08 — Specialist U.S. duties cannot disappear

As a compliance specialist, I want uncommon document duties captured as durable owned obligations, so that the everyday acknowledgment system remains simple without losing legally important follow-up.

- **Given** source evidence of an uncommon duty, **when** facts are frozen, **then** one stable Specialist Document Obligation is created with cause, owner, deadline provenance/evidence and next action.
- **Given** repeated events, **then** the obligation deduplicates; **given** multiple genuine duties, each remains separate in one grouped surface.
- **Given** no native contract/external evidence/corrected not-applicable proof, **then** delete/dismiss/force-close/bulk-close is impossible.

### US18-09 — U.S. documents have a short safe reference

As a donor-care or finance user, I want a short opaque acknowledgment reference, so that we can discuss a document safely without exposing donor facts or using an unwieldy identifier.

- **Given** first issuance, **then** one `ACK-XXXXX-XXXXX` locator is created under the exact idempotent operation.
- **Given** a named-token collision, **then** only that constraint triggers up to five CSPRNG candidates; all other failures fail normally; exhaustion fails closed and alerts.
- **Given** a correction, **then** the base remains and `vN` advances once; downloads/resends/retries never allocate a new reference.
- **Given** an unknown or unauthorized valid reference, **then** the response is indistinguishable and reveals no existence.

### US18-10 — Canada is invisible until deliberately enabled

As a tenant that does not issue Canadian official receipts, I want the Canadian pack to be structurally absent, so that it adds no navigation, setup, warnings, data, jobs, questions, or meaningful cost to my work.

- **Given** no enrollment, **when** any tenant UI/API/job/export/performance trace executes, **then** it performs no Canada-specific rows, queries, jobs, storage, warnings, fields, donor questions, or meaningful work.
- **Given** country/CAD/locale/Site/donor address/import/clone/caller flags, **then** none activates the pack.

### US18-11 — A Canadian issuer completes one clean activation

As an authorized Canadian ministry administrator, I want one clear proof-gated setup, so that ordinary eligible official receipts become automatic only after our exact issuer, signer, records, languages, history and custody are ready.

- **Given** an authorized admin intentionally starts setup, **then** one resumable four-task page proves issuer, authorization/records, appearance/locales, history/activation without a forced wizard or compliance percentage.
- **Given** any proof changes before submit, **then** activation is all-or-nothing and returns to the exact failed task.
- **Given** Canadian activation, **then** current proof identifies required primary and backup custody in Canada, proves production readability/decryption and a representative restore, and records tenant responsibility; no such check or UI exists for a nonparticipant.
- **Given** complete proof, **then** activation is prospective by default and routine eligible cash becomes automatic.

### US18-12 — Canadian serials are unique, nonreused and understandable

As a Canadian receipt specialist, I want one issuer-owned serial series with permanent nonreuse and clear dispositions, so that retries and corrections remain accountable without pretending every mathematical number must appear.

- **Given** a qualified issuance intent, **when** allocation occurs, **then** one issuer-local transaction creates/reuses one `R-` reservation and performs no external work.
- **Given** render/storage retry, **then** the same serial is reused; **given** final-form uncertainty, it is canceled/accounted, never recycled.
- **Given** `R-999999`, **then** the next valid display is `R-1000000` without overflow or lexical-order bugs.
- **Given** exact copy, **then** serial/bytes remain; **given** formal replacement, a new serial cites and atomically replaces the retained predecessor.

### US18-13 — Canadian signer authority is simple and protected

As an authorized Canadian issuer administrator, I want one current signer and one prepared successor with protected evidence, so that receipts remain legally reviewable without a tenant PKI or per-receipt ceremony.

- **Given** Canadian setup, **then** one current signer and at most one ready successor may exist, with nonoverlapping intervals and protected authorization evidence.
- **Given** a failed successor, **then** the current signer remains; **given** revocation, only not-yet-issued Canadian receipts pause.
- **Given** a template author/support user/export, **then** the real signer image is inaccessible; the PDF exposes accessible name/title and a decorative protected mark only.
- **Given** an issued artifact, **then** its hash joins the existing shared externally anchored append-only audit-checkpoint capability; a delay records `unanchored_pending`, alerts the accountable owner and reconciles to `anchored` without rewriting the receipt, changing currentness, or blocking authorized access.

### US18-14 — Official-document currentness is atomic

As a donor or staff user, I want exactly one truthful current official document, so that a failed correction never exposes two winners or silently replaces a valid predecessor.

- **Given** a replacement, **when** successor generation fails, **then** the predecessor remains current unless source policy already withdrew it; there are never two current downloads.
- **Given** source withdrawal before successor readiness, **then** one card truthfully says an updated document is being prepared and withholds invalid bytes.

### US18-15 — One request survives duplicate and ambiguous work

As an API caller or operations user, I want retries, crashes and duplicate requests to converge on one outcome, so that the platform never creates duplicate documents, identities or duplicate work.

- **Given** repeated submit, refresh, timeout, crash, worker retry, replay, or concurrency with identical pins, **then** one request and at most one canonical artifact result.
- **Given** reuse of the idempotency key with changed pins, **then** a visible conflict occurs.
- **Given** outcome ambiguity, **then** reconciliation proves state before another attempt or successor can run.

### US18-16 — Every current artifact is exact and validated

As a document recipient and records owner, I want every route to return the same fully validated stored bytes, so that opening, downloading, printing, ranging or sending never changes the document.

- **Given** rendered bytes, **when** any final validator, digest, store or read-back check fails, **then** no artifact becomes Ready/current.
- **Given** a ready artifact, **when** it is opened, downloaded, printed, ranged or handed to Phase 17, **then** every route yields the same object generation, length and digest.
- **Given** later template/fact/renderer/locale changes, **then** historical bytes remain unchanged.

### US18-17 — Donors retrieve one document safely

As a donor, I want one safe current-document action that works through my portal or a protected guest handoff, so that scanners and leaked selectors cannot reveal or consume my private document.

- **Given** an authorized portal user, **then** they see one current card and exact PDF while retained and authorized.
- **Given** an eligible guest notice, **then** `GET`/`HEAD`/scanner activity discloses nothing and consumes nothing; a deliberate same-origin `POST` with fragment-held verifier creates only the bounded receipt session.
- **Given** authority loss/revocation/replacement, **then** affected grants/sessions deny immediately and resolve only to permitted current lineage.

### US18-18 — Delivery never changes document truth

As a donor-care or finance user, I want delivery retries to resend the exact current artifact without changing it, so that an email failure cannot rerender, reissue or invalidate an official document.

- **Given** Phase 6 delay, bounce, complaint, duplicate webhook, or resend, **then** artifact, issuance, serial/reference and currentness do not change.
- **Given** resend, **then** Phase 17 references the exact current artifact; Phase 18 sends no email directly and no route rerenders.

### US18-19 — Batch failures are isolated

As a staff batch operator, I want item-level truth and retry-failed-only recovery, so that one bad record cannot block or duplicate every other recipient's document.

- **Given** mixed ready/excluded/blocked/already-current items, **then** the aggregate and each item remain truthful and only eligible items run.
- **Given** one poison/oversized/invalid item, **then** siblings proceed under fair bounded concurrency.
- **Given** retry-failed-only, **then** successful and ambiguous item identities/artifacts remain unchanged.

### US18-20 — Safe publication recovery is quiet

As an accountable staff user, I want bounded compatible recovery before freeze and exact fidelity afterward, so that routine inheritance stays quiet while real publication failures have one clear owner and action.

- **Given** expected configured inheritance, **then** it is normal success without warning.
- **Given** the expected primary is unusable, **then** recovery evaluates at most one affirmatively compatible prior publication at the same scope/locale before at most one exact-locale permitted ancestor; the first compatible candidate wins, a both-compatible case chooses the prior, and accountable staff see at most one quiet source explanation. Sibling, foreign-locale and system fallback remain forbidden.
- **Given** no compatible publication, **then** no request/identifier/artifact is created and one grouped **Fix publication** item appears.
- **Given** post-freeze failure, **then** only exact pins retry; no publication or renderer substitution occurs.

### US18-21 — Records requests are truthful

As a records/privacy administrator, I want clear bounded retention, hold and custody controls, so that I can meet lawful obligations without casual forever retention, direct deletion or a noisy general records suite.

- **Given** donor account/privacy closure, **then** access and unnecessary profile/convenience data may be removed immediately while lawful restricted artifact/source evidence remains separate and unavailable for fundraising.
- **Given** a preservation-floor/privacy-ceiling conflict, **then** the record becomes **Needs records review** rather than being deleted or kept forever by guess.
- **Given** an active hold, **then** its review date escalates but never releases it or widens access.
- **Given** a later law, policy or provider change, **then** an authorized qualified review creates one effective-dated successor and bounded impact set, preserves every prior schedule/trigger decision, and recalculates idempotently; a shorter result enters the ordinary grace/reproof/disposal lane and never mass-deletes.
- **Given** a permissioned records admin, **then** one quiet Records disclosure explains the controlling purpose, authority, dates and schedule version and offers only contract-enumerated documented extensions, scoped holds and custody/disposition evidence export.
- **Given** an activated Canadian issuer closes service, **then** ordinary app access ends only after either verified destination-custody transfer preserving issuer/history/holds or an explicit restricted records-only custody agreement; tenants that never enrolled see no related UI, data or work.
- **Given** repairable proof loss pauses a previously active Canadian pack, **then** eligible source plan facts continue under the active epoch while generation/issuance is held; **given** a confirmed legal lock or ended pack, **then** no later occurrence receives an issuable plan fact and the locked interval is never queued retroactively. In both cases permissioned historical plan facts, coverage, serials, artifacts, corrections, holds and records obligations remain available; a reactivation requires fresh proof and a new epoch.

### US18-22 — Disposal and restore cannot resurrect data

As a records/privacy administrator, I want staged verified disposal and restore suppression, so that the system never claims deletion too early or silently resurrects disposed data from backup.

- **Given** eligibility and no hold, **when** disposition runs, **then** it restricts access, observes grace, re-proves, destroys exact owned copies, waits for required backup/suppression conditions, and only then says **Disposed**.
- **Given** a partial provider failure, **then** the case remains repairable and never falsely reports completion.
- **Given** restore from an older snapshot, **then** the forward-only suppression journal replays before reads/workers and prevents disposed/restricted data from reappearing.
- **Given** final disposition proof, **then** it contains only record class, tenant/issuer, schedule version, reason code, operation/time, copy-class outcomes and narrow D11 nonreuse disposition under its own bounded schedule; it contains no name, address, amount, filename, storage path, rendered content, raw Party ID or raw hash.

### US18-23 — Nontechnical users can diagnose the next action

As a nontechnical staff user, I want one plain-language cause and one safe next action, so that I can resolve document problems without understanding queues, hashes, epochs or providers.

- **Given** any actionable terminal state, **then** the responsible role can identify what happened, what remained safe, and one next action without table/queue/provider/epoch/hash vocabulary.
- **Given** healthy automatic retries, compatible recovery or scheduled activation, **then** no modal/toast/email/bell/dashboard noise is generated.

### US18-24 — The clean-slate cutover leaves one path

As a release owner, I want an evidence-gated pre-production replacement with one final service path, so that the new system launches without legacy runtime, fabricated history or hidden technical debt.

- **Given** the pre-production environment assertion passes, **when** cutover completes, **then** schema/route/symbol inventories prove every purpose crosses the Generated Document service and every named prototype writer/reader is removed.
- **Given** any real production tenant, irreplaceable artifact/history or external dependency, **then** destructive work stops before mutation and requires re-grooming.

## Testing decisions — confirmed public seam

The primary test seam is the product-level Generated Document service. Tests submit a tenant/actor-scoped request with purpose, source-owned facts/issuance-authorization reference and idempotency key, then observe the logical document, states/timeline, current head, artifact identity and authorized exact bytes. Staff, donor, missionary, API, batch, schedule, correction and repair adapters MUST share this boundary.

Service tests use real Postgres/Supabase repositories where its constraints are product truth. Deterministic fakes are permitted only for volatile external ports: exact renderer adapter, private object storage, clock and ID/randomness. Required subordinate proof seams are:

1. renderer conformance against the D3 open/held-back corpus and exact qualified production deployment;
2. SQL migration/RLS/constraint/concurrency tests for tenant/issuer scope, immutability, uniqueness, idempotency, serial allocation, CAS, append-only transitions and atomic claims; and
3. thin Next.js/component/Playwright tests for authorization, download headers/no-store, accessible Templates/Documents/Batches interactions, donor one-document UX, and route-to-service delegation.

The existing direct native preview/render routes, text receipt/statement downloads, Unlayer editor, and migration tests are removal targets, not target business seams.

## Verification strategy

- **Unit/property:** semantic reference parser, Crockford tokens, serial formatting/allocation dispositions, state transitions, purpose/case selection, threshold boundaries, condition grammar, schedule resolver and effective-dated transition/impact-set recalculation, civil time/DST/time-zone-data generation, access epochs, retention floors/ceilings/bounded extension options, hold precedence and disposition ordering.
- **Database/integration:** real migrations, RLS/grants, composite FKs, restrictive deletes, one-current and one-artifact uniqueness, exact replay/different-fingerprint conflicts, concurrent correction/version/serial/head/appointment races, completed-approval offboarding versus explicit invalidation, Canadian custody-offboarding gates, stale fences, `SKIP LOCKED`/claim fairness and hostile tenant/issuer/Party IDs.
- **Fault/chaos:** crash before/after claim/render/finalize/upload/read-back/promotion/issuance/handoff; lost response; duplicate events; provider/database/storage outage; object corruption; partial range; stale worker; restore; hold-versus-disposal; appointment cancel/activate.
- **Renderer/PDF:** protected-text extraction, semantic tag tree, reading order, tables, alt text, language/RTL/CJK, glyph failure, embedded licensed fonts, page sizes, long tables, repeated headers/totals/counters/footnotes/page breaks/widows-orphans, 100+ pages, PDF/UA/PDF/A validators, visual comparison and assistive-technology review.
- **Security/privacy:** SSTI/code/query/SSRF/path/font/asset attacks, metadata leakage, IDOR, reference enumeration, scanner/link-preview/cache/referrer/history abuse, CSRF/origin, signed URL substitution, range mixing, support overreach, log/export redaction, disposal-proof allow/deny fields and secret absence.
- **UX/accessibility:** task-based studies for ordinary creation, proof/publish/schedule, single/batch generation, correction, Canadian setup, access, and repair; keyboard, screen reader, focus, status announcements, color independence, touch, mobile, 200%/400%, forced colors, reduced motion, long locale and RTL.
- **Scale/operations:** production-shaped one-off/API/scheduled/year-end batches, per-tenant fairness, memory/time/page/asset bounds, retry storms, guest/scanner amplification, storage/restore/readability, retention/disposal backlogs and no-Canada nonparticipant overhead.
- **Architecture closure:** CI forbidden-symbol/schema/route tests prove no prototype business path, direct writer, browser production facts, provider URL truth or second renderer/delivery/statement engine remains; package tests prove native versioned semantic portability without adding a legacy/foreign conversion runtime.

## Observability and runbooks

Metrics and structured evidence MUST support request state age/latency, attempts/retry/ambiguity, renderer/validator failure by purpose/publication/profile, artifact read-back/checksum drift/shared-checkpoint `unanchored_pending` age, queue depth/fairness/starvation, batch outcomes, publication resolution/recovery causes, appointment due/activation/block age and time-zone-data drift, U.S. obligation age/deadlines, Canadian readiness/serial/custody-offboarding disposition without donor PII, access denials/reissue/integrity, Phase 17 handoff mismatch, retention/hold/disposition age, restore-suppression proof and orphan objects.

Required runbooks cover: no renderer winner; stuck/ambiguous request; corrupted/missing artifact; cross-tenant denial spike; failed Canadian authority/signer/serial continuity; invalid legal pack; appointment failure; Phase 17 preparation or Phase 6 delivery failure; poison batch; storage/provider outage; key/access compromise; retention/hold conflict; partial disposal; restore resurrection; and D17 cutover stop.

## Release gates

Release is blocked until all companion-manifest stop assertions and the following evidence are green:

- D3 names at most one exact renderer winner and pins versions/licensing/deployment/rollback evidence.
- U.S. nonprofit tax/finance review approves exact cases, language, specialty list and product claims.
- Canadian federal and, where applicable, Québec legal/finance/records/privacy/security/accessibility review approves exact issuer, case, signer, serial, primary/backup Canadian custody, production readability/decryption, representative restore, tenant responsibility and secure access; direct attachment remains dark unless separately approved.
- Every output profile passes exact final-byte validation, accessibility, archival, font, locale, sandbox, long-document and load proof.
- Security threat model, hostile RLS/IDOR tests, private-storage exact-byte protocol and recipient authorization pass.
- Fairness, seasonal capacity, alert/runbook, backup/restore, shared audit-checkpoint, bounded retention extension, Canadian custody offboarding, hold/disposal and suppression-replay evidence pass.
- D17 environment gate certifies no production/irreplaceable state and closure tests prove one writer/reader/service path.
- PRD, manifest, ADRs, OpenSpec, predecessor amendments, roadmap, phase map, parity matrix and the published ticket set express one congruent authority model.

## Implementation order

1. Freeze vocabulary, purpose/authority manifest, supersession list, test harness and D17 environment assertion.
2. Run the D3 contest before renderer-dependent production work; no preference becomes authority.
3. Build the smallest tenant-safe immutable relational core and one Generated Document service.
4. Build structured drafts/commits/proof/publication/head behavior and exact renderer/finalizer/storage boundary.
5. Ship one U.S. ordinary receipt tracer from source facts through artifact, authorization, Phase 17 content handoff, Phase 6 dispatch and exact resend, and correction.
6. Add the Phase 19 item seam for official annual documents and the separately purposed optional Support overview, then batches, tribute, pledge and approved custom purposes through the same contract.
7. Add U.S. specialist obligations and the opt-in Canadian issuer/serial/signer/case package behind its release gates.
8. Add records schedules, holds, verified disposal/restore suppression, scheduling and grouped operations surfaces.
9. Delete every prototype path in the same pre-production program and prove closure; never leave a temporary fallback.
10. Complete production-shaped legal, accessibility, security, UX, scale, restore and operations evidence before activation.

## Anti-overengineering guardrail

The permanent system is one purpose contract, one source-owned Facts Package, one compatible publication, one idempotent request, bounded subordinate attempts, one exact current artifact, one authorized logical-document projection, one governed Phase 17 content/Phase 6 delivery handoff, and one exception surface. New primitives require a proven launch purpose and an authority owner. “Future-proof” means stable typed contracts, provider-neutral ports, immutable pins and additive post-launch evolution—not speculative platforms.

## Definition of done

Phase 18 is done only when every user story and traceability row passes through the confirmed public seam; all release gates are evidenced; the U.S. and selectively enabled Canadian catalogs are qualified; one current accessible exact PDF is reliable for staff/donor/authorized missionary access; batches and repairs are item-authoritative and calm; retention/restore/disposal are truthful; and repository/schema/route inventories prove zero reachable prototype runtime. Tests, accessibility evidence, legal/finance records, runbooks, docs/OpenSpec/ADRs, and clean-cut closure are part of done.

## Further notes

- The companion research record is dated planning evidence, not legal advice, vendor certification, renderer qualification, or permission to activate a jurisdiction pack. Time-sensitive law, provider behavior, standards, validators, renderer builds, licenses, retention rules, protected copy, and operational limits must be revalidated by the named release owners.
- Epic #907 and children #908–#961 are the published implementation
  decomposition. #908–#910 are closed; #911–#961 remain open and are not
  dispatched. Publication does not claim that any behavior is built, and this
  PRD does not authorize further dispatch.

## Dated Phase 21 D26 records-export boundary (2026-08-02)

Phase 21 D11/D12 financial facts and approved support-statement view may be
represented in a D26 records package, but Phase 18 alone owns the admitted Facts
Package, Logical Document, exact artifact bytes, currentness, correction,
recipient access, and generated-document Records Schedule Contract. A D26
package resolves current authority through Phase 18 and may include only the
authorized exact artifact or one explicit owner-domain reference.

D26 is not document publication, donor delivery, a Phase 19 Audit/print
fulfillment package, Canadian-issuer activation or closure proof, or an artifact
hold/disposition command. D26 may manage its semantic package and Coverage
Manifest, records-schedule binding/resolution, retention meaning, external-copy
and destination-custody assertions, and requested hold/disposition truth. Phase
29 alone executes physical package-byte staging, storage, delivery, hold, and
disposal, and only after current Phase 3/10/12 classification, authorization,
step-up, and egress decisions succeed. Phase 29 returns exact execution evidence
but does not own or weaken those decisions. None of those operations changes
Phase 18 artifact authority or lifecycle state.
Missing, disposed, quarantined, or unauthorized Phase 18 bytes are never
silently regenerated or labelled included, and a D26 download, external-copy
assertion, or verified destination transfer does not change Phase 18 retention,
access, currentness, or custody obligations.
