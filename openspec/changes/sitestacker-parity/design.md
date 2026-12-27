# Design — SiteStacker Parity Program (Phase 0)

## Context

Phase 0 stabilizes the baseline before parity work. It is governance + evidence
only; it ships no features. These decisions came from a structured Phase 0 grill
(2026-07-03).

## Decisions

- **Outcome parity, not blueprint parity.** SiteStacker is the benchmark of what
  a missions org must be able to accomplish; the platform builds those outcomes
  on its own model. Rationale: cloning SiteStacker's structure would fight the
  platform's surface/boundary model and produce bolt-ons.
- **Benchmark = official SiteStacker docs, cited or "not yet sourced."** No live
  SiteStacker instance is in use. Known limitation: docs describe features, not
  always operational depth.
- **Baseline = the live commit, with the develop→production gap recorded.** As
  of 2026-07-03: `production` HEAD `fb168d89` (2026-06-20) is the live candidate;
  `develop` HEAD `44c2637e` is 374 commits ahead. Confirming the true live
  commit is a human-only (Lane 2) task.
- **Two-lane truth-finding.** Lane 1 = repo/agent-provable; Lane 2 = human-only
  live confirmation. The live state is never assumed.
- **Governance by reference.** The existing boundary specs are the binding
  rules; the program points to them and adds one parity-specific reminder rather
  than restating them (avoids drift).
- **Program-only up front.** Only enough is written to govern the program; each
  of the 25 areas is specified in its own change + PRD when it is built.
- **One roadmap governs phase architecture (added 2026-07-07, Roadmap v2).**
  The phase set/numbering/ordering/dependencies live in
  `docs/prds/sitestacker-parity/roadmap.md` (v3 adopted 2026-09-22,
  Phases 45–48 added 2026-11-30, Phase 49 added 2026-12-22; v2 numbering
  retained);
  `phase-map.md` mirrors it and loses on conflict. Rationale: the program
  re-sequenced once already (v1→v2 renumbered every phase above 9); without a
  single source of truth plus a mandatory renumbering-map + congruence-sweep
  rule and "Phase N (Name)" citation discipline, stale numbers silently
  misroute future PRDs, issues, and agents. Roadmap revisions are the only
  way ordering changes.
- **Recurring commitments and fixed-total pledges preserve separate truth
  (added 2026-07-13, Phase 16).** A recurring commitment records repeated
  support without a promised cumulative balance; a fixed-total pledge records
  an explicit cumulative promise. Collection arrangements and provider objects
  execute or evidence collection but do not define either promise. Expected
  occurrences, execution, payment finality, ledger posting, fulfillment
  applications, recognition, and posted contributions remain separately owned.
  Recurring groups contain stable destination-line identities; effective line-
  term versions remain distinct from authoritative calendar schedule epochs;
  and only compatible current pairs share a billing cohort/provider executor.
  Every active cadence policy features exactly one enabled cadence—monthly
  whenever enabled. Donor schedule boundaries validate in preview and again
  under lock. Pause/resume preserves the grid, recurring-to-fixed coverage uses
  one effective count-once temporal link, and provider subscriptions own
  ordinary renewal execution but never product recovery eligibility or timing.
  Rationale: the legacy one-subscription-to-one-`donor_pledges` topology
  collapses incompatible meanings, cannot represent independently manageable
  lines, and is unsafe under replay, provider-control loss, ACH delayed
  finality, provider-owned retry, or fixed-pledge fulfillment.
- **OpenSpec reconciliation is explicit, not retrospective (added
  2026-07-13).** The merged `donation-lifecycle` requirement is corrected
  through this dated change's `MODIFIED` delta. The still-active
  `add-recurring-giving` and `add-donor-self-service` changes are amended in
  place to consume the Phase 16 model and expressly record that their original
  legacy-pledge topology is superseded. Historical archived changes remain
  unchanged.
- **System messages are one governed platform capability, not Email Studio
  plus exceptions (added 2026-07-19, Phase 17).** One code-governed catalog
  defines stable message contracts and their Reserved/Live/Retired lifecycle.
  One normative executable manifest expands five immutable compile-time profiles
  into complete flat contracts for all 18 Target Live candidates, with exact
  fact walls, trigger bindings, action/surface/retention envelopes, generated
  projections, a separate protected system-default namespace, and dated
  producer/obligation plus decision/test closure artifacts. Runtime inheritance
  and inferred safety defaults are prohibited.
  Producer domains own events, facts, recipients, protected actions, business
  fences, official truth, and completion. Phase 17 owns immutable structured
  presentation, publication, whole-message resolution, bounded Delivery Plans,
  and notification presentation; Phase 6 remains the single recipient-specific
  intent, dispatch, provider-evidence, and communication-history spine. This
  prevents templates, provider objects, mutable bindings, or workflows from
  becoming a second source of business truth.
- **Tenant freedom is broad inside an explicit safety envelope (added
  2026-07-19, Phase 17).** Tenants can control permitted content, tone, Brand
  Kit, Role Layouts, organization/site variants, any canonical human-language
  locale in the pinned IANA/Unicode standards catalog, one of two bounded
  fallback priorities, optional Delivery Plan steps,
  sender profiles, reply destinations, and native portability. Contracts retain
  the minimum legal/security/payment/receipt truth, recipient authority,
  consent, protected actions, and source-owned facts. Publications and their
  compatible dependencies are complete, immutable, diffable, synthetic-data
  previewable, proportionally reviewed, and atomically published.
- **Transport is tenant-owned and subordinate to prepared product identity
  (added 2026-07-19, Phase 17).** Resend is the only email provider, but every
  tenant brings one proved Resend account/domain/connection and there is no
  shared tenant-message fallback. One Default Sender Profile plus bounded
  same-domain profiles and independent contract-purpose reply destinations
  compose into immutable delivery snapshots. Recipient-specific preparation
  freezes content, locale, presentation, protected-action reference,
  sender/reply/connection, and hashes before provider I/O. Recovery distinguishes
  definitely unsubmitted from possibly submitted work, reconciles unknown
  outcomes, and never blindly rerenders or replays.
- **Tenant and platform mail share one structurally scoped spine (added
  2026-07-19, Phase 17).** Every execution/history row carries an explicit
  tenant-or-platform owner arc and scope-prefixed keys/FKs. Tenant Party/contact
  and tenant connection/profile fields are mutually exclusive with the closed
  platform-recipient authority union; v1 admits only the exact revisioned
  `eve_platform_owner` authority and fixed platform connection/profile. Provider
  envelopes are single-scope; tenant roles cannot reach platform rows; no
  caller/provider field or fake tenant chooses ownership. Eve retains source
  policy and Discord. Phase 17 owns any exact cataloged Eve contract,
  publication/compiler, and platform connection/profile proof; Phase 6 owns its
  recipient-specific delivery and history. Customer-account security mail needs
  a future distinct recipient-authority branch.
- **Notification, history, portability, and reserved channels stay bounded
  (added 2026-07-19, Phase 17).** In-product notifications use one Asym attention
  projection model and never become business/task truth. Durable communication
  history stays body-free; eligible tenant messages may retain one encrypted,
  support-safe recent copy for at most 30 days, while platform-scoped messages
  retain no readable copy in this generation. Native packages create
  destination-owned drafts without authority, secrets, or recipient history.
  SMS records consent/readiness/suppression evidence while transport remains
  structurally unavailable. General workflows remain Phase 34, inbound replies
  Phase 26, broad portal notification centers Phases 25/28, campaigns Phase 32,
  and official documents/statements their producing phases.
- **Phase 17 architecture decisions are recorded once (added 2026-07-19).**
  Canonical `docs/adr/0025`–`0032` bind protected actions, Delivery Plans,
  notifications, dark SMS
  evidence, mutually exclusive tenant/platform Resend ownership and composed delivery identity, the structured
  document and presentation graph, body-free history/recent copy, and immutable
  preparation/recovery. The full product contract lives in
  `specs/outbound-communications/spec.md`; the dated full requirement deltas in
  `platform-surfaces` and `platform-boundaries` remove the older unbounded
  tenant-control and contribution-specific automation routing ambiguity.
- **Generated documents preserve separate durable authorities (added
  2026-07-21, Phase 18).** One bounded relational Document Production module
  and one product-level Generated Document service keep the immutable Document
  Definition Publication, source-owned Facts Package, idempotent Generation
  Request, optional source-authorized Issuance, and exact private Artifact
  separate. Source domains retain issuance validity and correction-effect
  authority; Phase 18 owns D9/D11 code-governed reference/serial allocation,
  nonreuse/disposition, and artifact linkage after admitted freeze. Render
  Attempts are subordinate technical evidence and Phase 17 Delivery is external.
  Templates and renderers cannot query source tables, decide legal or money
  truth, allocate identifiers, select statement populations, or turn a send/
  download into issuance. Staff use Templates, Documents, and Batches; recipients
  see one authorized logical document and one current PDF action.
- **One evidence-qualified renderer produces one exact accessible artifact
  (added 2026-07-21, Phase 18).** A pre-registered Prince-family versus Typst
  0.15.1 contest with Chromium control may select one production deployment or
  no winner. Each purpose selects one code-owned accessible output policy, and
  archival conformance is added to the same PDF rather than creating a peer
  file. Structured authoring, Approved Data Views, immutable publication,
  code-owned U.S./opt-in Canadian packs, proof-gated resolution, current-object
  authorization, scanner-resistant shared protected actions, item-authoritative
  batches, records schedules, and one future publication appointment remain
  purpose-bound and tenant-safe.
- **The pre-production prototype runtime is removed rather than migrated
  (added 2026-07-21, Phase 18).** A server-authoritative environment/data/
  dependency assertion must first prove there are no production tenants,
  irreplaceable artifacts, or relied-upon external dependencies. Only then may
  the disposable environment be reset to the canonical schema and every
  snapshot, scaffold, live-text, hard-coded-send, mutable-root, browser-facts,
  Unlayer/native-switch, provider-URL, direct-write, and alternate reader/writer
  path be deleted. An indeterminate or positive proof stops the line for
  re-grooming. No importer, compatibility view, archive, dual path, shadow
  migration, or fabricated history ships.
- **Statement operations coordinate separate authorities through one reviewed
  release (added 2026-07-24, Phase 19).** One immutable Run Preflight pins
  source-authoritative Statement Subjects, facts closure, participation,
  document and communication resolution, recipient delivery, fulfillment, and
  policy. One atomic Start transaction creates the canonical purpose-pinned
  Statement Run and opens the release barrier without external I/O. Phase 19
  coordinates but does not absorb Phase 7 eligibility/facts, Phase 14
  recognition, Phase 18 document/artifact, or Phase 17/6 communication truth.
  The Year-End Operations workspace is a derived operational projection rather
  than a campaign parent or lifecycle authority.
- **Tenant control stays broad inside explicit statement contracts (added
  2026-07-24, Phase 19).** Tenants control compatible pre-start participation,
  Statement Delivery Profiles, self-print/mail-house/direct-mail posture,
  staff capabilities, bounded review strengthening, run control, operational
  completion, and one target-ready date. They cannot override legal-donor
  identity, eligibility, coverage, current artifact, privacy, suppression,
  provider finality, or tenant-fair capacity. The ordinary path remains
  automatic and low-ceremony.
- **Official and recognition documents never collapse (added 2026-07-24,
  Phase 19).** Official documents use exact Phase 7 legal-donor Statement
  Subjects. Household and disclosed-DAF recognition may appear only through the
  separate optional `giving.summary.informational@1` Support overview, always
  labeled **Not a tax document** and absent by default. Shared destinations and
  presentation groups never create joint legal truth.
- **Frozen runs recover through owner-specific append-only lanes (added
  2026-07-24, Phase 19).** Destination succession, cooperative Pause/Resume/
  Stop, year-boundary check late facts, contextual help, supplemental runs,
  exact-current copy requests, staff completion, and audit-package retrieval
  preserve immutable release evidence and route each action to its source
  owner. Unknown provider outcomes reconcile before new effects. The live-text
  annual statement path is removed rather than extended.

## Non-goals

- No feature parity implemented in Phase 0.
- The 374 unreleased commits are recorded, not shipped; ship-or-not is a later
  human decision.
- No exhaustive up-front spec of the 25 areas.
- No product implementation, migration, issue dispatch, or communication send
  is authorized by the Phase 16 specification package.
- No product implementation, migration, transport activation, catalog
  activation, tenant credential collection, message publication, bulk send, or
  issue dispatch is authorized by the Phase 17 specification package.
- No product implementation, destructive cutover, renderer selection, Canadian
  activation, document publication, artifact generation, migration, or issue
  dispatch is authorized by the Phase 18 specification package.
- No product implementation, provider activation, live statement release,
  mailpiece submission, data migration, or issue dispatch is authorized by the
  Phase 19 specification package.

## Risks / trade-offs

- **Live state unverifiable from repo** → mitigated by Lane 2 + stop condition
  SC1 in the evidence file; parity phases plan against the confirmed _committed_
  baseline until Lane 2 completes.
- **Doc-based benchmark misses operational depth** → mitigated by capturing
  depth per-area at build time, and by the acceptance-test column being
  outcome-based.
- **Overlap with OpenSpec PR #462** → mitigated by an explicit reconcile
  follow-up; the matrix points to #462 where it already governs an area.
- **Existing Email Studio and Resend tables look more complete than they are** →
  mitigated by explicit REAL-versus-FORWARD anchors and migration requirements.
  Mutable templates, `is_active` bindings, singular settings, and provider logs
  are predecessor inputs; they are not the Phase 17 catalog, publication,
  prepared-message, recovery, or communication-history authority.
- **A configurable message product can become a second workflow engine or a
  second truth store** → mitigated by producer ownership, fixed Delivery Plan
  slots, typed facts, one Phase 6 send/history seam, and hard phase boundaries.
  The unique Delivery Plan occurrence header and atomic release compiler are
  coordination inside that Phase 6 spine; they are not another queue, outbox,
  scheduler, workflow run, communication ledger, or outcome authority.
- **Tenant freedom can weaken safety or deliverability** → mitigated by complete
  immutable publications, contract-owned protected truth, proportional review,
  same-domain proved sender profiles, purpose-bound replies, server-side
  resolution, and no shared Resend fallback.
- **Recovery can duplicate or mutate a message after provider uncertainty** →
  mitigated by separate server-derived semantic-identity and immutable-command
  hashes, the durable preparation boundary, distinct artifact/envelope AAD,
  typed failure ownership, indeterminate reconciliation, precise quarantine,
  and proof-gated recovery limited to eligible unprepared,
  prepared-definitely-unsubmitted, or exact contract-permitted definitely
  rejected work.

## Open questions

- Lane 2 (live confirmation) is owned by the platform owner (founder), to
  perform or delegate to an ops lead with hosting access (see the evidence
  file). The remaining action is scheduling and completing it — not deciding who
  is accountable.
- Should the 374-commit gap be closed (release) before parity Phase 1 starts?
  (Recorded, deliberately not forced by Phase 0.)

## Cross-owner decisions after the September 23 audit

The [congruence decision record](../../../docs/ai/audits/2026-09-23-contract-congruence.md#unresolved-owner-decisions)
is the current route for the discovered conflicts and explicit owner rulings:

- **C-01 — settled by Phase 28 D48, formally reconciled 2026-10-18:** the
  organization chooses the existing supported posted-correction approval policy.
  New configuration retains the light default; preserve explicit stronger
  policy, current-policy admission, immutable audit, append-only correction
  and independently required risk/money-out controls. Pending work is never
  approved or executed merely because policy changes.
- **C-02 — accepted September 23:** follow
  [ADR-0206](../../../docs/adr/0206-immutable-posted-financial-facts-and-owner-operational-state.md).
  Keep the entire posted financial header, lines and postings immutable; place
  mutable Phase 13–15 operational state in separate owner records and expose
  coherent joins. The durable posting/freeze fact cannot be undone by mutable
  state. Preserve exact multi-source acknowledgment, owner transactions and
  source recovery. Qualify the schema, writers/readers and enforcement before
  activation; acceptance does not prove that runtime exists.

Qualification cannot supply a missing policy decision. Independent source work
may proceed under its settled contract; C-01 now has its explicit ruling, but
policy publication cannot declare its implementation qualified.

## Phase 3 foundation governance — AL-490

The [Phase 3 PRD](../../../docs/prds/sitestacker-parity/phase-03-minimum-permission-role-scoped-projection-foundation.md),
including its dated amendments, owns this documentation packet. The existing
single-context authorization requirement is retained; added identity/access and
outbound-communication requirements cover role/row/field floors, consent,
widening and export. Future runtime tasks remain unchecked.

The intended shared enforcement belongs in `packages/api`; donor and missionary
apps consume projections rather than independently selecting sensitive fields.
Asym Postgres owns static field policy and pending policy-change records.
Capabilities remain code-authoritative. The surface registry is extensible text
data rather than an enum; new surfaces are data inserts, born blind until their
fields are classified. Legal Entity is subtract-only inside Tenant, not a new
policy dimension. Classification, census review, golden promotion
parity, RLS/boundary checks and current context revalidation qualify later wiring.
The retired CRM shadow-sync stack supplies no runtime dependency.

Canonical accepted decisions record intent, not implementation:

- [ADR-A / 0209](../../../docs/adr/0209-static-field-policies-and-subtract-only-projection.md): field-only policies (with tenant-scoped missionary field overrides) and one subtract-only resolver.
- [ADR-B / 0210](../../../docs/adr/0210-code-authoritative-capability-foundation.md): typed code registry and read-only foundation; future-additive tables remain deferred.
- [ADR-C / 0211](../../../docs/adr/0211-distinct-human-approval-for-projection-widening.md): immediate narrowing, single-admin audited tenant toggles for admitted missionary supporter fields (optional two-person approval), and mandatory distinct-human maker-checker approval for platform-baseline widening.
- [ADR-D / 0212](../../../docs/adr/0212-one-export-policy-and-shared-csv-safe-cell.md): exportable authority and one shared CSV cell serializer.

Communications consume Phase 17 preparation and Phase 6 intent/dispatch; official
documents consume Phase 7 facts and Phase 18 admitted artifacts. Recipient consent
is checked at delivery/send, while staff synthetic authoring/preview and current
self-service access retain their own authorization. No new provider, direct-send,
text-receipt or historical notification-queue worker is authorized. Owner-dependent
outputs stay unavailable until qualified; unrelated foundation work can qualify
independently. Later families remain blind until classified by their source owner.

Future rollback is an audited inverse policy edit, subject to the same widening
classifier and approval; narrowing remains immediate. This documentation-only
change has no migration, provider effect or activation to roll back. Full
permission CRUD, capability tables, tenant overrides, rules engines and new
transport/provider work remain deferred.

## Phase 6 communication foundation — AL-551

The [current Phase 6 PRD](../../../docs/prds/sitestacker-parity/phase-06-shared-communication-event-model.md)
and October 8 issue reconciliation govern the **first build** of Mission
Control's existing communications capability. The existing outbound delta is
extended; there is no duplicate history or competing Phase 17 design.
[Seven canonical decisions F1–F7](../../../docs/adr/registry.md#accepted-phase-6-foundation-records--al-551)
and the [concrete future read recipe](../../../docs/prds/sitestacker-parity/phase-06-communication-views-build-pattern.md)
link every relevant owner/prerequisite.

Server-only `packages/api` owns the header/junction, sole `sendEmail` capture,
actual send-time gate evidence, exact scoped provider correlation/reducer and
role-safe resolver. Postgres target constraints preserve exclusive scope and
closed Party/contact revision, explicitly permitted no-Party authority or exact
service-only platform authority. The declared missionary communication surface
already exists in the platform baseline; a linked consumer boundary is sufficient
without another surface/capability requirement.

Support/care detail is permanently source-owned and atomically referenced;
legacy email consumers require proved bounded adapters/backfill/migration,
reader/FK disposition and writer fencing into one history. Missing mapping proof
blocks cutover; bounded compatibility is reversible before its qualified flip.
No address/provider payload selects identity or scope. Durable history contains
no body/address/personalized subject. Phase 17 owns catalog/compiler/preparation/
provider qualification; money/document snapshots and retention retain their
separate source owners. Publication rolls back as documentation only and moves
no data, providers, routes, jobs or settings.

#560/#561/#562 remain open planned producer slices. Future donor/missionary UI
uses their demonstrated safe projections and staff Activity assembly in the
portal/workspace phase. Mailchimp is a reserved integration, never an executable
channel; SMS/push and bulk remain reserved. Consent PR #502 is historically
merged, while current-authority integration and open hook issue #511 activation
remain gated. Deterministic docs verification, strict OpenSpec and active-delta
compatibility qualify this publication; runtime safety/activation gates remain
future obligations and are not substitutes for those documentation checks.
